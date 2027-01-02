import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const settingsTable = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const encryptedSecretsTable = sqliteTable('encrypted_secrets', {
  key: text('key').primaryKey(),
  ciphertext: text('ciphertext').notNull(),
  backend: text('backend').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const auditLogsTable = sqliteTable('audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actionType: text('action_type').notNull(),
  target: text('target').notNull(),
  status: text('status').notNull(),
  details: text('details'),
  createdAt: text('created_at').notNull(),
});

export const userProfileTable = sqliteTable('user_profile', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  fullName: text('full_name').notNull(),
  email: text('email').notNull(),
  phone: text('phone'),
  location: text('location'),
  headline: text('headline'),
  summary: text('summary'),
  skillsJson: text('skills_json').notNull().default('[]'),
  experiencesJson: text('experiences_json').notNull().default('[]'),
  educationJson: text('education_json').notNull().default('[]'),
  linksJson: text('links_json').notNull().default('{}'),
  certificationsJson: text('certifications_json').notNull().default('[]'),
  achievementsJson: text('achievements_json').notNull().default('[]'),
  languagesJson: text('languages_json').notNull().default('[]'),
  preferencesJson: text('preferences_json').notNull().default('{}'),
  updatedAt: text('updated_at').notNull(),
});

export const skillsTable = sqliteTable('skills', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  category: text('category').notNull().default('Other'),
  years: real('years').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const projectsTable = sqliteTable('projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  role: text('role'),
  url: text('url'),
  startDate: text('start_date'),
  endDate: text('end_date'),
  highlightsJson: text('highlights_json').notNull().default('[]'),
  techStackJson: text('tech_stack_json').notNull().default('[]'),
  oneLineSummary: text('one_line_summary').notNull().default(''),
  detailedDescription: text('detailed_description').notNull().default(''),
  problem: text('problem').notNull().default(''),
  solution: text('solution').notNull().default(''),
  domainTagsJson: text('domain_tags_json').notNull().default('[]'),
  githubUrl: text('github_url').notNull().default(''),
  demoUrl: text('demo_url').notNull().default(''),
  featured: integer('featured').notNull().default(0),
  sourceType: text('source_type').notNull().default('manual'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull().default(''),
});

export const embeddingsTable = sqliteTable('embeddings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  entityType: text('entity_type').notNull(),
  entityId: integer('entity_id').notNull(),
  sourceText: text('source_text').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  dimensions: integer('dimensions').notNull(),
  vectorJson: text('vector_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const answerBankTable = sqliteTable('answer_bank', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  question: text('question').notNull(),
  category: text('category').notNull().default('custom'),
  answer: text('answer').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
  usageCount: integer('usage_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const jobsTable = sqliteTable('jobs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  externalId: text('external_id'),
  source: text('source').notNull(),
  title: text('title').notNull(),
  company: text('company').notNull(),
  location: text('location'),
  remoteType: text('remote_type'),
  url: text('url').notNull(),
  description: text('description').notNull(),
  matchScore: real('match_score'),
  status: text('status').notNull().default('discovered'),
  discoveredAt: text('discovered_at').notNull(),
  jobHash: text('job_hash').notNull().default(''),
  canonicalUrl: text('canonical_url').notNull().default(''),
  remoteFlag: integer('remote_flag').notNull().default(0),
  requirementsJson: text('requirements_json').notNull().default('[]'),
  salary: text('salary').notNull().default(''),
  salaryMin: real('salary_min'),
  salaryMax: real('salary_max'),
  salaryCurrency: text('salary_currency').notNull().default('USD'),
  postedAt: text('posted_at').notNull().default(''),
  applyUrl: text('apply_url').notNull().default(''),
  applyMethod: text('apply_method').notNull().default('unknown'),
  applyEmail: text('apply_email').notNull().default(''),
  isNew: integer('is_new').notNull().default(1),
  hardFilterPassed: integer('hard_filter_passed').notNull().default(1),
  hardFilterReasonsJson: text('hard_filter_reasons_json').notNull().default('[]'),
  duplicateOfHash: text('duplicate_of_hash'),
  lastCheckedAt: text('last_checked_at'),
  rawJson: text('raw_json').notNull().default('{}'),
});

export const companyWatchlistsTable = sqliteTable('company_watchlists', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  companyName: text('company_name').notNull(),
  atsType: text('ats_type').notNull(),
  slug: text('slug').notNull(),
  careersUrl: text('careers_url').notNull().default(''),
  enabled: integer('enabled').notNull().default(1),
  etag: text('etag'),
  lastModified: text('last_modified'),
  lastSyncedAt: text('last_synced_at'),
  jobsFound: integer('jobs_found').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const careerWatchersTable = sqliteTable('career_watchers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  label: text('label').notNull(),
  url: text('url').notNull(),
  enabled: integer('enabled').notNull().default(1),
  lastSnapshotHash: text('last_snapshot_hash').notNull().default(''),
  lastSnapshotJson: text('last_snapshot_json').notNull().default('{}'),
  lastSyncedAt: text('last_synced_at'),
  jobsFound: integer('jobs_found').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const connectorStatesTable = sqliteTable('connector_states', {
  id: text('id').primaryKey(),
  enabled: integer('enabled').notNull().default(1),
  etag: text('etag'),
  lastModified: text('last_modified'),
  lastRunAt: text('last_run_at'),
  nextRunAt: text('next_run_at'),
  lastStatus: text('last_status').notNull().default('idle'),
  lastMessage: text('last_message').notNull().default(''),
  jobsFoundLastRun: integer('jobs_found_last_run').notNull().default(0),
});

export const jobMatchesTable = sqliteTable('job_matches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  score: real('score').notNull(),
  breakdownJson: text('breakdown_json').notNull(),
  extractedRequirementsJson: text('extracted_requirements_json').notNull(),
  matchedSkillsJson: text('matched_skills_json').notNull().default('[]'),
  missingSkillsJson: text('missing_skills_json').notNull().default('[]'),
  redFlagsJson: text('red_flags_json').notNull().default('[]'),
  hardFailReasonsJson: text('hard_fail_reasons_json').notNull().default('[]'),
  eligibilityDecision: text('eligibility_decision').notNull(),
  selectedProjectsJson: text('selected_projects_json').notNull().default('[]'),
  profileUpdatedAt: text('profile_updated_at').notNull(),
  scoredAt: text('scored_at').notNull(),
  stale: integer('stale').notNull().default(0),
});

export const applicationsTable = sqliteTable('applications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('tailoring'),
  tailoredResumePath: text('tailored_resume_path'),
  tailoredCoverLetter: text('tailored_cover_letter'),
  externalThreadId: text('external_thread_id'),
  submittedAt: text('submitted_at'),
  updatedAt: text('updated_at').notNull(),
});

export const documentVersionsTable = sqliteTable('document_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  versionNumber: integer('version_number').notNull(),
  templateId: text('template_id').notNull().default('classic-ats'),
  resumeJson: text('resume_json').notNull(),
  resumeHtml: text('resume_html').notNull(),
  resumeText: text('resume_text').notNull(),
  resumePdfPath: text('resume_pdf_path').notNull().default(''),
  coverLetterText: text('cover_letter_text').notNull(),
  coverLetterHtml: text('cover_letter_html').notNull(),
  coverLetterPdfPath: text('cover_letter_pdf_path').notNull().default(''),
  companyAboutContext: text('company_about_context').notNull().default(''),
  atsScore: real('ats_score').notNull().default(0),
  atsReportJson: text('ats_report_json').notNull(),
  truthfulnessJson: text('truthfulness_json').notNull(),
  iterationsRun: integer('iterations_run').notNull().default(1),
  approved: integer('approved').notNull().default(0),
  editedManually: integer('edited_manually').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const applyQueueTable = sqliteTable('apply_queue', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  documentVersionId: integer('document_version_id').references(() => documentVersionsTable.id, {
    onDelete: 'set null',
  }),
  sourceKey: text('source_key').notNull(),
  mode: text('mode').notNull().default('review_first'),
  status: text('status').notNull().default('queued'),
  dryRun: integer('dry_run').notNull().default(0),
  priority: integer('priority').notNull().default(50),
  attemptCount: integer('attempt_count').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  nextRunAt: text('next_run_at').notNull(),
  lastError: text('last_error'),
  humanPrompt: text('human_prompt'),
  pendingQuestionJson: text('pending_question_json'),
  answeredQuestionsJson: text('answered_questions_json').notNull().default('[]'),
  filledFieldsJson: text('filled_fields_json').notNull().default('{}'),
  screenshotsJson: text('screenshots_json').notNull().default('[]'),
  emailPreviewJson: text('email_preview_json'),
  strategyUsed: text('strategy_used'),
  companyRoleKey: text('company_role_key').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  completedAt: text('completed_at'),
});

export const applyAttemptsTable = sqliteTable(
  'apply_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    queueItemId: integer('queue_item_id').references(() => applyQueueTable.id, {
      onDelete: 'cascade',
    }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobsTable.id, { onDelete: 'cascade' }),
    attemptNo: integer('attempt_no').notNull(),
    strategy: text('strategy').notNull(),
    status: text('status').notNull(),
    reason: text('reason'),
    durationMs: integer('duration_ms').notNull().default(0),
    fieldsFound: integer('fields_found').notNull().default(0),
    fieldsFilled: integer('fields_filled').notNull().default(0),
    fieldsFailedJson: text('fields_failed_json').notNull().default('[]'),
    confirmationJson: text('confirmation_json'),
    screenshotIdsJson: text('screenshot_ids_json').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('apply_attempts_job_idx').on(table.jobId, table.attemptNo),
    index('apply_attempts_queue_idx').on(table.queueItemId),
  ]
);

export const inboxEmailsTable = sqliteTable('inbox_emails', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  externalMessageId: text('external_message_id').notNull(),
  threadId: text('thread_id'),
  provider: text('provider').notNull().default('manual'),
  applicationId: integer('application_id').references(() => applicationsTable.id, {
    onDelete: 'set null',
  }),
  jobId: integer('job_id').references(() => jobsTable.id, { onDelete: 'set null' }),
  linkConfidence: real('link_confidence').notNull().default(0),
  linkReason: text('link_reason'),
  fromName: text('from_name').notNull().default(''),
  fromEmail: text('from_email').notNull(),
  fromDomain: text('from_domain').notNull().default(''),
  toEmail: text('to_email').notNull().default(''),
  subject: text('subject').notNull(),
  snippet: text('snippet').notNull().default(''),
  bodyText: text('body_text').notNull(),
  classification: text('classification').notNull().default('other'),
  classificationConfidence: real('classification_confidence').notNull().default(0),
  extractedDetailsJson: text('extracted_details_json').notNull().default('{}'),
  suggestedReplySubject: text('suggested_reply_subject'),
  suggestedReplyBody: text('suggested_reply_body'),
  isSchedulingConfirmation: integer('is_scheduling_confirmation').notNull().default(0),
  replyStatus: text('reply_status').notNull().default('none'),
  icsContent: text('ics_content'),
  calendarEventId: text('calendar_event_id'),
  calendarEventLink: text('calendar_event_link'),
  receivedAt: text('received_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const applicationEventsTable = sqliteTable('application_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  applicationId: integer('application_id')
    .notNull()
    .references(() => applicationsTable.id, { onDelete: 'cascade' }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  fromStatus: text('from_status'),
  toStatus: text('to_status'),
  metadataJson: text('metadata_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
});

export const autopilotStateTable = sqliteTable('autopilot_state', {
  id: integer('id').primaryKey(),
  status: text('status').notNull().default('idle'),
  lastHeartbeatAt: text('last_heartbeat_at'),
  lastCycleAt: text('last_cycle_at'),
  pausedReason: text('paused_reason'),
  lastAttemptedJobId: integer('last_attempted_job_id'),
  lastAttemptStartedAt: text('last_attempt_started_at'),
  runId: text('run_id'),
  pacerStateJson: text('pacer_state_json'),
  updatedAt: text('updated_at').notNull(),
});

export const autopilotTasksTable = sqliteTable('autopilot_tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').references(() => jobsTable.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(),
  status: text('status').notNull().default('queued'),
  attemptCount: integer('attempt_count').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  nextRunAt: text('next_run_at').notNull(),
  lastError: text('last_error'),
  payloadJson: text('payload_json').notNull().default('{}'),
  resultJson: text('result_json').notNull().default('{}'),
  startedAt: text('started_at'),
  completedAt: text('completed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const platformConnectionsTable = sqliteTable('platform_connections', {
  platform: text('platform').primaryKey(),
  label: text('label').notNull(),
  loginUrl: text('login_url').notNull(),
  connected: integer('connected').notNull().default(0),
  status: text('status').notNull().default('needs_login'),
  accountHint: text('account_hint').notNull().default(''),
  lastConnectedAt: text('last_connected_at'),
  lastCheckedAt: text('last_checked_at'),
});

export const founderOutreachTable = sqliteTable('founder_outreach', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').references(() => jobsTable.id, { onDelete: 'set null' }),
  company: text('company').notNull(),
  startupTag: text('startup_tag').notNull().default('Startup Hiring'),
  ycBatch: text('yc_batch').notNull().default(''),
  roleTitle: text('role_title').notNull(),
  jobUrl: text('job_url').notNull().default(''),
  location: text('location').notNull().default(''),
  isActivelyHiring: integer('is_actively_hiring').notNull().default(1),
  verifiedSource: text('verified_source').notNull().default(''),
  founderName: text('founder_name').notNull().default('Founding Team / Hiring Lead'),
  founderTitle: text('founder_title').notNull().default('Founder / Hiring Lead'),
  founderLinkedinUrl: text('founder_linkedin_url').notNull().default(''),
  founderEmail: text('founder_email').notNull().default(''),
  linkedinConnectionNote: text('linkedin_connection_note').notNull().default(''),
  linkedinMessage: text('linkedin_message').notNull().default(''),
  emailSubject: text('email_subject').notNull().default(''),
  emailBody: text('email_body').notNull().default(''),
  status: text('status').notNull().default('draft'),
  sentAt: text('sent_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const usersTable = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  recoveryHash: text('recovery_hash').notNull(),
  recoverySalt: text('recovery_salt').notNull(),
  role: text('role').notNull().default('member'),
  lastLoginAt: text('last_login_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const authSessionsTable = sqliteTable('auth_sessions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id')
    .notNull()
    .references(() => usersTable.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const savedJobsTable = sqliteTable('saved_jobs', {
  jobId: integer('job_id')
    .primaryKey()
    .references(() => jobsTable.id, { onDelete: 'cascade' }),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
});

export const appNotificationsTable = sqliteTable('app_notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull().default('info'),
  title: text('title').notNull(),
  message: text('message').notNull(),
  targetSection: text('target_section').notNull().default('dashboard'),
  read: integer('read').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const outreachContactsTable = sqliteTable(
  'outreach_contacts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    company: text('company').notNull(),
    companyUrl: text('company_url').notNull().default(''),
    waasCompanyUrl: text('waas_company_url').notNull().default(''),
    founderName: text('founder_name').notNull().default(''),
    founderTitle: text('founder_title').notNull().default(''),
    linkedinUrl: text('linkedin_url').notNull().default(''),
    email: text('email').notNull().default(''),
    emailSourceUrl: text('email_source_url').notNull().default(''),
    emailConfidence: real('email_confidence').notNull().default(0),
    discoveredAt: text('discovered_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('outreach_contacts_company_idx').on(table.company)]
);

export const outreachSequencesTable = sqliteTable(
  'outreach_sequences',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id').references(() => jobsTable.id, { onDelete: 'set null' }),
    contactId: integer('contact_id').references(() => outreachContactsTable.id, {
      onDelete: 'set null',
    }),
    company: text('company').notNull(),
    companyNormalized: text('company_normalized').notNull(),
    roleTitle: text('role_title').notNull(),
    companyRoleKey: text('company_role_key').notNull(),
    jobUrl: text('job_url').notNull().default(''),
    mode: text('mode').notNull().default('assisted'),
    status: text('status').notNull().default('active'),
    stopReason: text('stop_reason'),
    repliedAt: text('replied_at'),
    followupChannel: text('followup_channel'),
    followupScheduledAt: text('followup_scheduled_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('outreach_sequences_status_idx').on(table.status),
    index('outreach_sequences_company_role_idx').on(table.companyRoleKey),
    uniqueIndex('outreach_sequences_active_company_uidx')
      .on(table.companyNormalized)
      .where(sql`${table.status} IN ('active', 'paused', 'needs_human')`),
  ]
);

export const outreachTouchesTable = sqliteTable(
  'outreach_touches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sequenceId: integer('sequence_id')
      .notNull()
      .references(() => outreachSequencesTable.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull(),
    channel: text('channel').notNull(),
    isFollowup: integer('is_followup').notNull().default(0),
    status: text('status').notNull().default('planned'),
    subject: text('subject').notNull().default(''),
    body: text('body').notNull().default(''),
    maxChars: integer('max_chars'),
    scheduledAt: text('scheduled_at').notNull(),
    sentAt: text('sent_at'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    externalMessageId: text('external_message_id'),
    screenshotPath: text('screenshot_path'),
    skipReason: text('skip_reason'),
    errorMessage: text('error_message'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('outreach_touches_seq_idx').on(table.sequenceId, table.stepOrder),
    index('outreach_touches_due_idx').on(table.status, table.scheduledAt),
    index('outreach_touches_channel_sent_idx').on(table.channel, table.status, table.sentAt),
  ]
);


