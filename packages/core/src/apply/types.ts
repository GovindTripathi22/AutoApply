import type {
  ApplyAnsweredItem,
  ApplyEmailPreview,
  ApplyMode,
  ApplyPendingQuestion,
  ApplySourceKey,
  ApplyStepScreenshot,
  ApplyStrategyResult,
  CandidateProfile,
  DocumentVersionRecord,
  NormalizedJobRecord,
  ProjectRecord,
  SkillRecord,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import type { LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';

export interface ApplyRuntimeDeps {
  db: AutoApplyDb;
  settingsStore: SettingsStore;
  profileVault: ProfileVaultService;
  rateLimiter: AuditAndRateLimiter;
  llmProviderFactory?: () => LlmProvider;
  logger?: StructuredLogger;
  screenshotsDir: string;
  sendEmailFn?: EmailSendFn;
  verifySmtpFn?: () => Promise<{ ok: boolean; message: string }>;
}

export interface EmailSendPayload {
  to: string;
  from: string;
  subject: string;
  bodyText: string;
  attachments: Array<{ filename: string; path: string }>;
  transport: 'smtp' | 'gmail_api';
}

export type EmailSendFn = (payload: EmailSendPayload) => Promise<{ messageId: string; transport: string }>;

export interface ApplyStrategyContext {
  queueItemId: number;
  job: NormalizedJobRecord;
  sourceKey: ApplySourceKey;
  mode: ApplyMode;
  dryRun: boolean;
  docs: DocumentVersionRecord;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  humanAnswers: Record<string, string>;
  approvedFinalSubmit: boolean;
  screenshotsDir: string;
  deps: ApplyRuntimeDeps;
}

export interface ApplyStrategy {
  readonly id: string;
  readonly name: string;
  canHandle(job: NormalizedJobRecord, sourceKey: ApplySourceKey): boolean;
  apply(ctx: ApplyStrategyContext): Promise<ApplyStrategyResult>;
}

export type {
  ApplyAnsweredItem,
  ApplyEmailPreview,
  ApplyPendingQuestion,
  ApplyStepScreenshot,
  ApplyStrategyResult,
};
