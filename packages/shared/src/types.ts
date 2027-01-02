export type NavSection =
  | 'dashboard'
  | 'action-center'
  | 'jobs'
  | 'outreach'
  | 'applications'
  | 'review-queue'
  | 'profile'
  | 'projects'
  | 'inbox'
  | 'settings'
  | 'logs'
  | 'admin';

export type LlmProviderId = 'ollama' | 'gemini' | 'groq';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type AuditActionType =
  | 'apply'
  | 'apply_human_intervention'
  | 'send_email'
  | 'founder_outreach'
  | 'platform_login'
  | 'inbox_sync'
  | 'calendar_create'
  | 'llm_generate'
  | 'llm_embed'
  | 'llm_test_connection'
  | 'settings_update'
  | 'github_fetch'
  | 'resume_parse'
  | 'discovery_sync'
  | 'freshness_check'
  | 'match_score'
  | 'document_generate'
  | 'company_about_scrape'
  | 'autopilot_cycle'
  | 'backup_export'
  | 'outreach_sequence';

export type ApplySourceKey =
  | 'linkedin'
  | 'naukri'
  | 'foundit'
  | 'instahyre'
  | 'wellfound'
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workable'
  | 'email'
  | 'fallback';

export type ApplyMode = 'auto' | 'review_first' | 'manual';

export type ApplyQueueStatus =
  | 'queued'
  | 'running'
  | 'review_pending'
  | 'needs_human'
  | 'succeeded'
  | 'failed'
  | 'dry_run'
  | 'cancelled';

export type ApplyUiBucket = 'applied' | 'review' | 'blocked' | 'retryable';

export type TerminalReason =
  | 'captcha'
  | 'interactive_captcha'
  | 'security_verification'
  | 'legal_consent'
  | 'salary_required_but_blank'
  | 'account_required'
  | 'linkedin_auto_send_disabled'
  | 'duplicate_application'
  | 'job_closed'
  | 'mail_not_configured'
  | 'unsupported_portal';

export type ApplyFailureReasonCode =
  | TerminalReason
  | 'awaiting_approval'
  | 'submit_button_not_found'
  | 'no_visible_form'
  | 'execution_context_destroyed'
  | 'navigation'
  | 'rate_limit'
  | 'http_429'
  | 'form_field_required_unfilled'
  | 'form_field_optional_unfilled';

export type ApplicationStatus =
  | 'discovered'
  | 'tailoring'
  | 'ready_for_review'
  | 'applied'
  | 'submitted'
  | 'acknowledged'
  | 'screening'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'ghosted';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface AuditLogRecord {
  id: number;
  actionType: string;
  target: string;
  status: 'allowed' | 'rate_limited' | 'succeeded' | 'failed';
  details: string | null;
  createdAt: string;
}

export interface AppSettings {
  activeProvider: LlmProviderId;
  ollamaBaseUrl: string;
  ollamaChatModel: string;
  ollamaEmbedModel: string;
  geminiModel: string;
  geminiEmbedModel: string;
  groqModel: string;
  runInBackgroundTray: boolean;
  minimizeToTrayOnClose: boolean;
  onboardingCompleted: boolean;
  onboardingStep: number;
  maxExternalActionsPerMinute: number;
  maxExternalActionsPerDay: number;
  theme: 'light' | 'dark';
  matchEligibilityThreshold: number;
  matchBorderlineThreshold: number;
  fastPollMinutes: number;
  aggregatorPollMinutes: number;
  browserPollMinutes: number;
  schedulerEnabled: boolean;
  discoveryKeywords: string;
  playwrightProfileDir: string;
  // Phase 5: Apply Engine & Safety Rails
  applyModeBySource: Record<ApplySourceKey, ApplyMode>;
  applyDailyCaps: Record<ApplySourceKey, number>;
  applyMinDelaySec: number;
  applyMaxDelaySec: number;
  applyWorkHoursEnabled: boolean;
  applyWorkHoursStart: number;
  applyWorkHoursEnd: number;
  applyKillSwitch: boolean;
  applyDryRun: boolean;
  allowSimilarRoles: boolean;
  emailTransport: 'smtp' | 'gmail_api';
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpFromEmail: string;
  // Phase 6: Inbox Tracker & Calendar
  inboxPollEnabled: boolean;
  inboxPollMinutes: number;
  autoGhostAfterDays: number;
  inboxAutoSendSchedulingReplies: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapMailbox: string;
  // Phase 7: Autopilot, Notifications & Startup
  autopilotEnabled: boolean;
  autopilotConcurrency: number;
  autopilotMaxRetries: number;
  autopilotBackoffBaseSec: number;
  autopilotPollSeconds: number;
  autopilotMinAtsScore: number;
  launchAtLogin: boolean;
  notificationsEnabled: boolean;
  notifyOnInterview: boolean;
  notifyOnAttentionNeeded: boolean;
  notifyOnApplyFailure: boolean;
  dailyApplicationGoal: number;
  // Phase 13: Founder Outreach Sequence Settings
  outreachMode: OutreachSequenceMode;
  outreachWaasDailyCap: number;
  outreachLinkedinDailyCap: number;
  outreachLinkedinWeeklyCap: number;
  outreachEmailDailyCap: number;
  linkedinPremium: boolean;
  linkedinAutoSend: boolean;
  linkedinSendWithoutNote: boolean;
  followUpDelayDaysMin: number;
  followUpDelayDaysMax: number;
  outreachBrowserDelayMinSec: number;
  outreachBrowserDelayMaxSec: number;
  autopilotCreateOutreachSequence: boolean;
}

export interface SecretStatus {
  geminiKeyConfigured: boolean;
  groqKeyConfigured: boolean;
  adzunaConfigured: boolean;
  joobleConfigured: boolean;
  smtpPasswordConfigured: boolean;
  gmailTokenConfigured: boolean;
  imapPasswordConfigured: boolean;
  encryptionBackend: 'electron-safe-storage' | 'aes-256-gcm-local';
}

export interface LlmTestConnectionResult {
  provider: LlmProviderId;
  ok: boolean;
  latencyMs: number;
  model: string;
  message: string;
  sampleOutput?: string;
}

export interface LlmGenerateResult {
  provider: LlmProviderId;
  model: string;
  text: string;
  parsed?: unknown;
  attempts: number;
  latencyMs: number;
}

export interface LlmEmbedResult {
  provider: LlmProviderId;
  model: string;
  dimensions: number;
  vector: number[];
  attempts: number;
  latencyMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remainingMinute: number;
  remainingDay: number;
  retryAfterMs: number;
  reason?: string;
}

export interface WorkspaceStats {
  jobsCount: number;
  eligibleJobsCount: number;
  newJobsCount: number;
  applicationsCount: number;
  reviewQueueCount: number;
  projectsCount: number;
  skillsCount: number;
  answerBankCount: number;
  embeddingsCount: number;
  auditEventsCount: number;
  logEntriesCount: number;
  dbPath: string;
  logFilePath: string;
  schemaVersion: string;
}

export interface PlatformInfo {
  runtime: 'electron' | 'web';
  platform: string;
  traySupported: boolean;
  safeStorageAvailable: boolean;
}

export interface ProfileLink {
  label: string;
  url: string;
}

export interface EducationItem {
  id: string;
  school: string;
  degree: string;
  field: string;
  startDate: string;
  endDate: string;
  gpa?: string;
  coursework?: string;
}

export interface ExperienceItem {
  id: string;
  company: string;
  title: string;
  location: string;
  startDate: string;
  endDate: string;
  current: boolean;
  bullets: string[];
}

export interface CertificationItem {
  id: string;
  name: string;
  issuer: string;
  date: string;
  url?: string;
}

export interface AchievementItem {
  id: string;
  title: string;
  description: string;
  date?: string;
}

export interface LanguageItem {
  id: string;
  name: string;
  proficiency: string;
}

export type RemotePreference = 'remote' | 'hybrid' | 'onsite' | 'any';

export interface CandidatePreferences {
  workAuthorization: string;
  noticePeriod: string;
  currentCtc: string;
  expectedCtc: string;
  salaryFloor: number | null;
  currency: string;
  preferredLocations: string[];
  relocation: boolean;
  remotePreference: RemotePreference;
  targetRoles: string[];
  blacklistCompanies: string[];
  blacklistKeywords: string[];
}

export interface CandidateProfile {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  headline: string;
  summary: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  otherLinks: ProfileLink[];
  education: EducationItem[];
  experience: ExperienceItem[];
  certifications: CertificationItem[];
  achievements: AchievementItem[];
  languages: LanguageItem[];
  preferences: CandidatePreferences;
  updatedAt: string;
}

export type SkillCategory =
  | 'Language'
  | 'Framework'
  | 'Database'
  | 'Cloud & DevOps'
  | 'AI / ML'
  | 'Tools'
  | 'Soft Skill'
  | 'Other';

export interface SkillRecord {
  id: number;
  name: string;
  category: SkillCategory;
  years: number;
  hasEmbedding: boolean;
  embeddingModel?: string;
  updatedAt: string;
}

export const DOMAIN_TAGS = [
  'fullstack',
  'ML',
  'AI',
  'data',
  'DevOps',
  'mobile',
  'backend',
  'frontend',
  'systems',
  'security',
] as const;

export type ProjectDomainTag = (typeof DOMAIN_TAGS)[number];

export interface ProjectRecord {
  id: number;
  title: string;
  oneLineSummary: string;
  detailedDescription: string;
  problem: string;
  solution: string;
  techStackTags: string[];
  domainTags: string[];
  role: string;
  metricsImpact: string[];
  githubUrl: string;
  demoUrl: string;
  startDate: string;
  endDate: string;
  featured: boolean;
  sourceType: 'manual' | 'github' | 'resume';
  hasEmbedding: boolean;
  embeddingModel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectInput {
  title: string;
  oneLineSummary: string;
  detailedDescription: string;
  problem: string;
  solution: string;
  techStackTags: string[];
  domainTags: string[];
  role: string;
  metricsImpact: string[];
  githubUrl: string;
  demoUrl: string;
  startDate: string;
  endDate: string;
  featured: boolean;
  sourceType?: 'manual' | 'github' | 'resume';
}

export interface GitHubRepoSummary {
  name: string;
  fullName: string;
  description: string;
  htmlUrl: string;
  homepage: string;
  language: string;
  topics: string[];
  stargazersCount: number;
  updatedAt: string;
  defaultBranch: string;
}

export type AnswerBankCategory =
  | 'notice_period'
  | 'why_company'
  | 'strengths'
  | 'visa_status'
  | 'salary'
  | 'behavioral'
  | 'custom';

export interface AnswerBankRecord {
  id: number;
  question: string;
  category: AnswerBankCategory;
  answer: string;
  tags: string[];
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SemanticSearchResult {
  entityType: 'project' | 'skill';
  entityId: number;
  title: string;
  subtitle: string;
  score: number;
  model: string;
}

export interface ParsedResumeDraft {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  headline: string;
  summary: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  skills: Array<{ name: string; category: SkillCategory; years: number }>;
  education: EducationItem[];
  experience: ExperienceItem[];
  certifications: CertificationItem[];
  achievements: AchievementItem[];
  languages: LanguageItem[];
  projects: ProjectInput[];
}

// Phase 2: Job Discovery Types

export type ApplyMethod = 'easy_apply' | 'external_form' | 'email' | 'unknown';
export type RemoteWorkType = 'remote' | 'hybrid' | 'onsite' | 'unknown';
export type JobStatus = 'discovered' | 'eligible' | 'review_queue' | 'skipped' | 'closed' | 'applied';
export type AtsProviderType =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workable'
  | 'smartrecruiters'
  | 'recruitee';

export type ConnectorKind = 'ats' | 'aggregator' | 'browser' | 'watcher' | 'alert_ingest';
export type ConnectorFrequencyTier = 'fast' | 'aggregator' | 'browser';

export interface CompanyWatchTarget {
  id: number;
  companyName: string;
  atsType: AtsProviderType;
  slug: string;
  careersUrl: string;
  enabled: boolean;
  etag: string | null;
  lastModified: string | null;
  lastSyncedAt: string | null;
  jobsFound: number;
  createdAt: string;
}

export interface CareerWatcherTarget {
  id: number;
  label: string;
  url: string;
  enabled: boolean;
  lastSnapshotHash: string;
  lastSyncedAt: string | null;
  jobsFound: number;
  createdAt: string;
}

export interface ConnectorStatusRecord {
  id: string;
  name: string;
  kind: ConnectorKind;
  tier: ConnectorFrequencyTier;
  enabled: boolean;
  requiresAuthOrKey: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'idle' | 'ok' | 'error' | 'skipped';
  lastMessage: string;
  jobsFoundLastRun: number;
}

export interface DiscoverySyncSummary {
  connectorsRun: string[];
  fetchedCount: number;
  insertedCount: number;
  dedupedCount: number;
  hardFilteredCount: number;
  closedMarkedCount: number;
  scoredCount: number;
  errors: Array<{ source: string; message: string }>;
}

// Phase 3: Matching Engine Types

export interface ExtractedJobRequirements {
  mustHaveSkills: string[];
  niceToHaveSkills: string[];
  minYearsExperience: number | null;
  maxYearsExperience: number | null;
  seniority: 'intern' | 'junior' | 'mid' | 'senior' | 'staff' | 'lead' | 'unknown';
  domain: string;
  keywords: string[];
  redFlags: string[];
  workAuthRequirement: string;
  extractedBy: string;
}

export interface MatchScoreBreakdown {
  embeddingSimilarity: number;
  mustHaveCoverage: number;
  experienceFit: number;
  locationRemoteFit: number;
  titleSimilarity: number;
}

export interface SelectedProjectMatch {
  projectId: number;
  title: string;
  oneLineSummary: string;
  featured: boolean;
  domainTags: string[];
  techStackTags: string[];
  embeddingScore: number;
  finalRankScore: number;
  reason: string;
}

export type EligibilityDecision = 'eligible' | 'review_queue' | 'skipped';

export interface JobMatchResult {
  jobId: number;
  score: number;
  breakdown: MatchScoreBreakdown;
  matchedSkills: string[];
  missingSkills: string[];
  redFlags: string[];
  hardFailReasons: string[];
  eligibilityDecision: EligibilityDecision;
  extractedRequirements: ExtractedJobRequirements;
  selectedProjects: SelectedProjectMatch[];
  profileUpdatedAt: string;
  scoredAt: string;
  stale: boolean;
}

export interface NormalizedJobRecord {
  id: number;
  jobHash: string;
  canonicalUrl: string;
  title: string;
  company: string;
  location: string;
  remoteFlag: boolean;
  remoteType: RemoteWorkType;
  description: string;
  requirements: string[];
  salary: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  postedAt: string;
  source: string;
  applyUrl: string;
  applyMethod: ApplyMethod;
  applyEmail: string;
  discoveredAt: string;
  isNew: boolean;
  status: JobStatus;
  hardFilterPassed: boolean;
  hardFilterReasons: string[];
  duplicateOfHash: string | null;
  lastCheckedAt: string | null;
  matchScore: number | null;
  matchResult: JobMatchResult | null;
}

// Phase 4: Tailored Document Generator Types

export type ResumeTemplateId = 'classic-ats' | 'modern-ats' | 'compact-ats';

export interface TailoredExperienceItem {
  id: string;
  company: string;
  title: string;
  location: string;
  startDate: string;
  endDate: string;
  current: boolean;
  bullets: string[];
}

export interface TailoredProjectItem {
  projectId: number;
  title: string;
  role: string;
  startDate: string;
  endDate: string;
  techStackTags: string[];
  githubUrl: string;
  demoUrl: string;
  bullets: string[];
}

export interface TailoredResumeContent {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  headline: string;
  links: string[];
  summary: string;
  skills: string[];
  experience: TailoredExperienceItem[];
  projects: TailoredProjectItem[];
  education: EducationItem[];
  certifications: CertificationItem[];
}

export interface TruthfulnessViolation {
  category: 'skill' | 'metric' | 'employer' | 'title' | 'date' | 'degree' | 'cliche';
  claim: string;
  reason: string;
}

export interface TruthfulnessCheckResult {
  passed: boolean;
  violations: TruthfulnessViolation[];
  checkedBy: string;
}

export interface AtsScoreBreakdown {
  keywordCoverage: number;
  sectionPresence: number;
  dateConsistency: number;
  parseability: number;
  lengthFit: number;
  contactDetection: number;
  stuffingPenalty: number;
}

export interface AtsScoreReport {
  score: number;
  breakdown: AtsScoreBreakdown;
  matchedKeywords: string[];
  missingKeywords: string[];
  parsedSections: string[];
  pageCount: number;
  allowedPages: number;
  extractedTextPreview: string;
  fixes: string[];
}

export interface DocumentVersionRecord {
  id: number;
  jobId: number;
  versionNumber: number;
  templateId: ResumeTemplateId;
  resumeContent: TailoredResumeContent;
  resumeHtml: string;
  resumeText: string;
  resumePdfPath: string;
  coverLetterText: string;
  coverLetterHtml: string;
  coverLetterPdfPath: string;
  companyAboutContext: string;
  atsScore: number;
  atsReport: AtsScoreReport;
  truthfulness: TruthfulnessCheckResult;
  iterationsRun: number;
  approved: boolean;
  editedManually: boolean;
  createdAt: string;
}

export interface DocumentJobSummary {
  job: NormalizedJobRecord;
  versionCount: number;
  latestVersion: DocumentVersionRecord | null;
}

// Phase 5: Apply Engine Types

export interface ApplyStepScreenshot {
  step: number;
  label: string;
  imagePath: string;
  timestamp: string;
  url: string;
}

export interface ApplyPendingQuestion {
  id: string;
  question: string;
  fieldType: 'text' | 'select' | 'radio' | 'checkbox' | 'legal' | 'confirm_submit';
  options?: string[];
  reason: string;
  suggestedCategory?: AnswerBankCategory;
}

export interface ApplyAnsweredItem {
  question: string;
  answer: string;
  source: 'answer_bank' | 'profile' | 'llm' | 'eeo_decline' | 'human';
  savedToAnswerBank: boolean;
}

export interface ApplyEmailPreview {
  to: string;
  subject: string;
  body: string;
  attachments: string[];
  transport: string;
}

export interface ApplyStrategyResult {
  status: 'success' | 'needs_human' | 'failed';
  strategyId: string;
  message: string;
  screenshots: ApplyStepScreenshot[];
  humanPrompt?: string;
  pendingQuestion?: ApplyPendingQuestion;
  answeredQuestions: ApplyAnsweredItem[];
  filledFields: Record<string, string>;
  emailPreview?: ApplyEmailPreview;
  challengeDetected?: string;
  requiresFinalReview?: boolean;
}

export interface ApplyQueueItemRecord {
  id: number;
  jobId: number;
  documentVersionId: number | null;
  sourceKey: ApplySourceKey;
  mode: ApplyMode;
  status: ApplyQueueStatus;
  dryRun: boolean;
  priority: number;
  attemptCount: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError: string | null;
  humanPrompt: string | null;
  pendingQuestion: ApplyPendingQuestion | null;
  answeredQuestions: ApplyAnsweredItem[];
  filledFields: Record<string, string>;
  screenshots: ApplyStepScreenshot[];
  emailPreview: ApplyEmailPreview | null;
  strategyUsed: string | null;
  companyRoleKey: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  jobTitle: string;
  jobCompany: string;
  jobLocation: string;
  applyUrl: string;
  applyMethod: ApplyMethod;
  applyEmail: string;
  versionNumber: number | null;
  atsScore: number | null;
}

export interface DailyCapUsage {
  sourceKey: ApplySourceKey;
  usedToday: number;
  cap: number;
}

export interface ApplicationTrackingRecord {
  id: number;
  jobId: number;
  title: string;
  company: string;
  location: string;
  source: string;
  applyUrl: string;
  applyMethod: ApplyMethod;
  status: ApplicationStatus;
  matchScore: number | null;
  tailoredResumePath: string | null;
  tailoredCoverLetter: string | null;
  submittedAt: string | null;
  updatedAt: string;
  latestQueueStatus: ApplyQueueStatus | null;
}

// Phase 6: Inbox Tracker, Timeline & Analytics Types

export type EmailClassification =
  | 'acknowledgment'
  | 'interview_invite'
  | 'assessment'
  | 'recruiter_reply'
  | 'rejection'
  | 'offer'
  | 'other';

export type InboxProviderType = 'gmail_oauth' | 'imap' | 'manual';
export type EmailReplyStatus = 'none' | 'drafted' | 'sent' | 'auto_sent';
export type ApplicationEventType =
  | 'doc_generated'
  | 'applied'
  | 'email_received'
  | 'email_sent'
  | 'status_change'
  | 'calendar_created'
  | 'notification'
  | 'manual_note';

export interface ExtractedEmailDetails {
  dates: string[];
  startIso: string | null;
  endIso: string | null;
  links: string[];
  interviewer: string | null;
  deadlines: string[];
  platformNotice: string | null;
}

export interface InboxEmailRecord {
  id: number;
  externalMessageId: string;
  threadId: string | null;
  provider: InboxProviderType;
  applicationId: number | null;
  jobId: number | null;
  linkedCompany: string | null;
  linkedRole: string | null;
  linkConfidence: number;
  linkReason: string | null;
  fromName: string;
  fromEmail: string;
  fromDomain: string;
  toEmail: string;
  subject: string;
  snippet: string;
  bodyText: string;
  classification: EmailClassification;
  classificationConfidence: number;
  extractedDetails: ExtractedEmailDetails;
  suggestedReplySubject: string | null;
  suggestedReplyBody: string | null;
  isSchedulingConfirmation: boolean;
  replyStatus: EmailReplyStatus;
  icsContent: string | null;
  calendarEventId: string | null;
  calendarEventLink: string | null;
  receivedAt: string;
  createdAt: string;
}

export interface ApplicationTimelineEvent {
  id: number;
  applicationId: number;
  jobId: number;
  type: ApplicationEventType;
  title: string;
  description: string;
  fromStatus: string | null;
  toStatus: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ApplicationBoardItem extends ApplicationTrackingRecord {
  emailsCount: number;
  latestClassification: EmailClassification | null;
  latestEmailSubject: string | null;
  latestEmailAt: string | null;
  documentVersionId: number | null;
  templateId: ResumeTemplateId | null;
  atsScore: number | null;
  nextInterviewAt: string | null;
}

export interface InboxNotificationAlert {
  emailId: number;
  applicationId: number | null;
  classification: EmailClassification;
  title: string;
  body: string;
}

export interface InboxWeeklyAnalytics {
  totalApplications: number;
  thisWeekApplications: number;
  activePipelineCount: number;
  responseCount: number;
  responseRate: number;
  interviewCount: number;
  interviewRate: number;
  offerCount: number;
  rejectionCount: number;
  ghostedCount: number;
  bySource: Array<{
    source: string;
    count: number;
    responses: number;
    interviews: number;
    responseRate: number;
  }>;
  byRole: Array<{
    role: string;
    count: number;
    responses: number;
    interviews: number;
  }>;
  byResumeVariant: Array<{
    variant: string;
    avgAtsScore: number;
    count: number;
    responses: number;
    interviews: number;
    responseRate: number;
  }>;
  weeklySeries: Array<{
    weekLabel: string;
    applied: number;
    responses: number;
    interviews: number;
    offers: number;
  }>;
}

// Phase 7: Autopilot, Mission Control Dashboard, Unified Review Queue & Backup

export type AutopilotRunState = 'idle' | 'running' | 'paused' | 'stopped';
export type AutopilotStage = 'discover' | 'match' | 'tailor' | 'ats_check' | 'apply' | 'track';
export type AutopilotTaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AutopilotTaskRecord {
  id: number;
  jobId: number | null;
  jobTitle: string | null;
  jobCompany: string | null;
  stage: AutopilotStage;
  status: AutopilotTaskStatus;
  attemptCount: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutopilotStatusSummary {
  state: AutopilotRunState;
  activeWorkers: number;
  concurrencyLimit: number;
  queuedCount: number;
  runningCount: number;
  pausedCount: number;
  completedTodayCount: number;
  failedCount: number;
  lastCycleAt: string | null;
  lastHeartbeatAt: string | null;
  pausedReason: string | null;
  recoveredAfterRestartOrSleep: number;
}

export interface DashboardActivityItem {
  id: string;
  timestamp: string;
  level: LogLevel;
  category: 'pipeline' | 'apply' | 'inbox' | 'audit' | 'system';
  title: string;
  detail: string;
  targetSection?: NavSection;
}

export interface DashboardAttentionItem {
  id: string;
  kind:
    | 'needs_human'
    | 'review_pending'
    | 'borderline_match'
    | 'apply_failed'
    | 'autopilot_failed'
    | 'low_ats';
  severity: 'high' | 'medium';
  title: string;
  subtitle: string;
  actionLabel: string;
  targetSection: NavSection;
  jobId: number | null;
  queueItemId: number | null;
  taskId: number | null;
}

export interface DashboardFunnelStage {
  key: string;
  label: string;
  count: number;
  conversionPct: number;
}

export interface DashboardPlatformHealthItem {
  sourceKey: ApplySourceKey;
  label: string;
  mode: ApplyMode;
  authStatus: 'connected' | 'session_ready' | 'needs_login' | 'api_ready' | 'unconfigured';
  authDetail: string;
  usedToday: number;
  capToday: number;
  lastSyncStatus: string;
  lastSyncMessage: string;
  lastRunAt: string | null;
  health: 'healthy' | 'warning' | 'degraded';
}

export interface DashboardSnapshot {
  autopilot: AutopilotStatusSummary;
  todayStats: {
    jobsDiscoveredToday: number;
    tailoredToday: number;
    appliedToday: number;
    responsesToday: number;
    interviewsTotal: number;
  };
  activityFeed: DashboardActivityItem[];
  needsAttention: DashboardAttentionItem[];
  responseFunnel: DashboardFunnelStage[];
  platformHealth: DashboardPlatformHealthItem[];
}

export type ReviewPackageKind = 'borderline_match' | 'document_review' | 'apply_approval';

export interface ReviewQueuePackageItem {
  id: string;
  jobId: number;
  reviewKind: ReviewPackageKind;
  job: NormalizedJobRecord;
  matchResult: JobMatchResult | null;
  latestDocument: DocumentVersionRecord | null;
  applyQueueItem: ApplyQueueItemRecord | null;
  createdAt: string;
}

export interface BackupExportResult {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  includedFiles: string[];
  base64: string;
  savedPath: string | null;
}

// Phase 8: Guided Setup Gate, Direct Platform Connections & Startup Founder Outreach

export type PlatformConnectionKey =
  | 'linkedin'
  | 'workatastartup'
  | 'naukri'
  | 'foundit'
  | 'instahyre'
  | 'wellfound';

export type PlatformConnectionStatus = 'connected' | 'needs_login' | 'opening';

export interface PlatformConnectionRecord {
  platform: PlatformConnectionKey;
  label: string;
  loginUrl: string;
  connected: boolean;
  status: PlatformConnectionStatus;
  accountHint: string;
  lastConnectedAt: string | null;
  lastCheckedAt: string | null;
}

export interface SetupReadiness {
  resumeUploaded: boolean;
  profileComplete: boolean;
  preferencesComplete: boolean;
  skillsCount: number;
  projectsCount: number;
  platformsConnectedCount: number;
  eligibleJobsCount: number;
  readyForAutoApply: boolean;
  missingSteps: string[];
}

export type OutreachChannel = 'linkedin' | 'email';

export type OutreachStatus = 'draft' | 'copied' | 'opened_linkedin' | 'sent_email' | 'skipped';

export interface FounderOutreachRecord {
  id: number;
  jobId: number | null;
  company: string;
  startupTag: string;
  ycBatch: string;
  roleTitle: string;
  jobUrl: string;
  location: string;
  isActivelyHiring: boolean;
  verifiedSource: string;
  founderName: string;
  founderTitle: string;
  founderLinkedinUrl: string;
  founderEmail: string;
  linkedinConnectionNote: string;
  linkedinMessage: string;
  emailSubject: string;
  emailBody: string;
  status: OutreachStatus;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// Phase 9: Autonomous One-by-One Auto-Apply & Local Small Language Model (SLM)

export type AutonomousApplyStep =
  | 'idle'
  | 'tailoring'
  | 'applying'
  | 'cooling_down'
  | 'pacing'
  | 'completed'
  | 'stopped'
  | 'paused_safety';

export type AutonomousApplyOutcome =
  | 'applied'
  | 'dry_run'
  | 'needs_human'
  | 'failed'
  | 'skipped';

export interface AutonomousApplyResultItem {
  jobId: number;
  title: string;
  company: string;
  outcome: AutonomousApplyOutcome;
  message: string;
  timestamp: string;
  applyUrl?: string;
  atsScore?: number | null;
  documentVersionId?: number | null;
  queueItemId?: number | null;
}

export type GateCheckId =
  | 'node_version'
  | 'sqlite_native'
  | 'migrations'
  | 'data_dir'
  | 'chromium'
  | 'preflight_profile'
  | 'ai_provider'
  | 'mail_transport';

export interface GateCheckFixAction {
  kind: 'install_chromium' | 'open_settings' | 'open_profile';
  target?: string;
}

export interface GateCheck {
  id: GateCheckId;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  fixAction?: GateCheckFixAction;
  blocksRun: boolean;
}

export interface PreRunGateResult {
  ready: boolean;
  checks: GateCheck[];
  blockingIds: GateCheckId[];
  missingProfileFields: string[];
  excludeEmailOnlyJobs: boolean;
}

export interface AutonomousApplyStatus {
  running: boolean;
  currentStep: AutonomousApplyStep;
  totalEligible: number;
  processedCount: number;
  appliedCount: number;
  skippedCount?: number;
  needsAttentionCount: number;
  failedCount: number;
  currentJobId: number | null;
  currentJobTitle: string | null;
  currentCompany: string | null;
  currentAtsScore?: number | null;
  remainingCount?: number;
  cooldownSecondsRemaining?: number | null;
  lastMessage: string;
  startedAt: string | null;
  updatedAt: string | null;
  recentResults: AutonomousApplyResultItem[];
  preRunGate?: PreRunGateResult;
}

export type DiscoverySourceRunStatus = 'pending' | 'running' | 'done' | 'skipped' | 'error';

export interface DiscoverySourceProgress {
  id: string;
  label: string;
  kind: ConnectorKind;
  status: DiscoverySourceRunStatus;
  fetched: number;
  inserted: number;
  eligible: number;
  message: string;
  durationMs: number;
}

export interface DiscoveryProgressSnapshot {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  completedSources: number;
  totalSources: number;
  currentSource: string | null;
  currentSourceLabel: string | null;
  keywordsUsed: string;
  locationUsed?: string;
  remoteOnlyUsed?: boolean;
  totalFetched: number;
  totalInserted: number;
  totalEligible: number;
  sources: DiscoverySourceProgress[];
}

export interface AutoApplyPreflightField {
  key:
    | 'fullName'
    | 'email'
    | 'phone'
    | 'location'
    | 'linkedinUrl'
    | 'githubUrl'
    | 'workAuthorization'
    | 'noticePeriod'
    | 'expectedCtc'
    | 'graduationYear';
  label: string;
  required: boolean;
  present: boolean;
  value: string;
  placeholder: string;
  hint: string;
}

export interface AutoApplyPreflightStatus {
  ready: boolean;
  resumeReady: boolean;
  eligibleJobsCount: number;
  missingRequired: string[];
  missingRecommended: string[];
  fields: AutoApplyPreflightField[];
  values: {
    fullName: string;
    email: string;
    phone: string;
    location: string;
    linkedinUrl: string;
    githubUrl: string;
    portfolioUrl: string;
    workAuthorization: string;
    sponsorshipNeeded: 'no' | 'yes' | 'unsure';
    noticePeriod: string;
    expectedCtc: string;
    graduationYear: string;
    relocation: boolean;
    remotePreference: 'remote' | 'hybrid' | 'onsite' | 'any';
  };
}

export type SlmDraftTone = 'concise' | 'technical' | 'warm';

export type SlmDraftTask =
  | 'founder_email'
  | 'founder_linkedin'
  | 'cover_letter'
  | 'follow_up_reply';

export interface SlmPreset {
  id: string;
  name: string;
  parameterSize: string;
  downloadSize: string;
  ramNeeded: string;
  bestFor: string;
  installed: boolean;
  active: boolean;
}

export interface SlmStatus {
  ollamaRunning: boolean;
  activeModel: string;
  activeProvider: LlmProviderId;
  engineMode: 'local-slm' | 'cloud-free-llm' | 'offline-composer';
  engineLabel: string;
  installedModels: string[];
  presets: SlmPreset[];
}

export interface SlmDraftResult {
  subject: string;
  body: string;
  linkedinNote?: string;
  engineUsed: string;
  latencyMs: number;
}

// Phase 10: Local Authentication, Saved Jobs, Notifications & Daily Goal

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  role: 'owner' | 'member';
  isAdmin?: boolean;
  loginId?: string;
  isSuspended?: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuthStatus {
  hasUsers: boolean;
  suggestedEmail?: string;
  suggestedName?: string;
  setupCodeRequired?: boolean;
}

export interface AuthSessionResult {
  token: string;
  user: AuthUser;
  recoveryKey?: string;
  expiresAt: string;
}

export type AppNotificationKind = 'info' | 'success' | 'warning' | 'interview';

export interface AppNotificationRecord {
  id: number;
  kind: AppNotificationKind;
  title: string;
  message: string;
  targetSection: NavSection;
  read: boolean;
  createdAt: string;
}

// Phase 12: Strictly-Authorized Admin Console & Live Agent Browser Preview

export type AdminUserActivityState = 'active' | 'idle' | 'offline' | 'suspended';

export type AdminLoginEventType =
  | 'login'
  | 'register'
  | 'logout'
  | 'password_reset'
  | 'session_revoked'
  | 'failed_login'
  | 'access_denied';

export interface AdminUserApplicationSummary {
  id: number;
  jobId: number;
  userId: number | null;
  userEmail: string;
  userName: string;
  company: string;
  roleTitle: string;
  source: string;
  status: string;
  applyUrl: string;
  atsScore: number | null;
  submittedAt: string | null;
  updatedAt: string;
}

export interface AdminLoginEventRecord {
  id: number;
  userId: number | null;
  loginId: string;
  email: string;
  fullName: string;
  eventType: AdminLoginEventType;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
}

export interface AdminUserRecord {
  id: number;
  loginId: string;
  email: string;
  fullName: string;
  role: 'owner' | 'member';
  isAdmin: boolean;
  isSuspended: boolean;
  activityState: AdminUserActivityState;
  activeSessionsCount: number;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  totalApplications: number;
  interviewsCount: number;
  offersCount: number;
  activeTargetCompanies: string[];
  recentApplications: AdminUserApplicationSummary[];
  recentLogins: AdminLoginEventRecord[];
}

export interface AdminOverviewSnapshot {
  generatedAt: string;
  authorizedAdminEmail: string;
  totals: {
    totalUsers: number;
    activeUsersNow: number;
    idleUsers: number;
    offlineUsers: number;
    suspendedUsers: number;
    activeSessions: number;
    totalApplications: number;
    totalInterviews: number;
    totalOffers: number;
    activeApplyQueueCount: number;
  };
  users: AdminUserRecord[];
  recentLogins: AdminLoginEventRecord[];
  recentApplications: AdminUserApplicationSummary[];
}

export interface AdminBrowserFrameRecord {
  id: string;
  queueItemId: number | null;
  jobId: number | null;
  jobTitle: string;
  company: string;
  step: number;
  label: string;
  url: string;
  timestamp: string;
  imageDataUrl: string;
  source: 'live_agent' | 'apply_step' | 'manual_capture';
}

export interface AdminBrowserPreviewSnapshot {
  agentRunning: boolean;
  agentStep: string;
  currentJobTitle: string | null;
  currentCompany: string | null;
  currentUrl: string | null;
  currentUserEmail: string | null;
  lastMessage: string;
  updatedAt: string;
  browserAvailable: boolean;
  latestFrame: AdminBrowserFrameRecord | null;
  recentFrames: AdminBrowserFrameRecord[];
}

// Phase 13: Founder Outreach Sequences

export type OutreachSequenceMode = 'assisted' | 'autonomous';

export type OutreachSequenceStatus =
  | 'active'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'replied'
  | 'needs_human';

export type OutreachTouchChannel = 'waas' | 'linkedin' | 'email';

export type OutreachTouchStatus =
  | 'planned'
  | 'awaiting_approval'
  | 'sending'
  | 'sent'
  | 'skipped'
  | 'needs_human'
  | 'failed'
  | 'replied'
  | 'bounced'
  | 'cancelled';

export interface OutreachContactRecord {
  id: number;
  company: string;
  companyUrl: string;
  waasCompanyUrl: string;
  founderName: string;
  founderTitle: string;
  linkedinUrl: string;
  email: string;
  emailSourceUrl: string;
  emailConfidence: number;
  discoveredAt: string;
  updatedAt: string;
}

export interface OutreachTouchRecord {
  id: number;
  sequenceId: number;
  stepOrder: number;
  channel: OutreachTouchChannel;
  isFollowup: boolean;
  status: OutreachTouchStatus;
  subject: string;
  body: string;
  maxChars: number | null;
  scheduledAt: string;
  sentAt: string | null;
  idempotencyKey: string;
  externalMessageId: string | null;
  screenshotPath: string | null;
  skipReason: string | null;
  errorMessage: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface OutreachSequenceRecord {
  id: number;
  jobId: number | null;
  contactId: number | null;
  company: string;
  companyNormalized: string;
  roleTitle: string;
  companyRoleKey: string;
  jobUrl: string;
  mode: OutreachSequenceMode;
  status: OutreachSequenceStatus;
  stopReason: string | null;
  repliedAt: string | null;
  followupChannel: 'email' | 'linkedin' | null;
  followupScheduledAt: string | null;
  createdAt: string;
  updatedAt: string;
  contact: OutreachContactRecord | null;
  touches: OutreachTouchRecord[];
}

export interface OutreachSequencePreview {
  jobId: number;
  company: string;
  roleTitle: string;
  jobUrl: string;
  duplicateWarning: string | null;
  contact: {
    companyUrl: string;
    waasCompanyUrl: string;
    founderName: string;
    founderTitle: string;
    linkedinUrl: string;
    email: string;
    emailSourceUrl: string;
    emailConfidence: number;
  };
  drafts: {
    waasNote: string;
    waasMaxChars: number;
    linkedinNote: string;
    linkedinMaxChars: number;
    emailSubject: string;
    emailBody: string;
    followupSubject: string;
    followupBody: string;
    followupChannelHint: 'email' | 'linkedin' | null;
  };
  warnings: string[];
}

export interface OutreachLimitsSnapshot {
  waasToday: number;
  waasDailyCap: number;
  linkedinToday: number;
  linkedinDailyCap: number;
  linkedinWeek: number;
  linkedinWeeklyCap: number;
  emailToday: number;
  emailDailyCap: number;
  linkedinPausedUntil: string | null;
  killSwitchActive: boolean;
}

export interface OutreachSequenceStatusSummary {
  engineState: 'idle' | 'running' | 'paused' | 'stopped';
  mode: OutreachSequenceMode;
  linkedinAutoSend: boolean;
  linkedinPremium: boolean;
  activeCount: number;
  pausedCount: number;
  awaitingApprovalCount: number;
  needsHumanCount: number;
  repliedCount: number;
  completedCount: number;
  limits: OutreachLimitsSnapshot;
  lastTickAt: string | null;
  readiness: {
    chromiumAvailable: boolean;
    chromiumDetail: string;
    waasConnected: boolean;
    linkedinConnected: boolean;
    emailConfigured: boolean;
    emailDetail: string;
  };
}




