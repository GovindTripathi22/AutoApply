import {
  classifyFailureReasonCode,
  getFailureReasonPolicy,
  type ApplyAnsweredItem,
  type ApplyFailureReasonCode,
  type ApplySourceKey,
  type ApplyStrategyResult,
  type NormalizedJobRecord,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { applyAttemptsTable } from '../db/schema';
import { classifyJobSourceKey } from './safetyRails';
import type { ApplyStrategy, ApplyStrategyContext } from './types';

export type StrategyId =
  | 'ats_hosted_form'
  | 'external_form'
  | 'board_easy_apply'
  | 'email'
  | 'fallback_assisted'
  | 'waas';

export interface StrategyConfirmation {
  type: 'url_change' | 'dom_confirmation' | 'email_message_id' | 'duplicate_historical' | 'dry_run' | 'strategy_success';
  detail?: string;
  confirmedAt: string;
}

export interface StrategyOutcome {
  strategyId: StrategyId | string;
  status: 'applied' | 'review' | 'blocked' | 'retryable' | 'skipped';
  reason: ApplyFailureReasonCode | string | null;
  terminal: boolean;
  confirmation?: StrategyConfirmation | null;
  fieldsFound: number;
  fieldsFilled: number;
  fieldsFailed: string[];
  answers: ApplyAnsweredItem[];
  screenshotIds: string[];
  durationMs: number;
  rawResult?: ApplyStrategyResult;
}

export interface StrategyChainContext {
  sourceKey?: ApplySourceKey;
  mailConfigured: boolean;
}

export interface StrategyAttemptRecord {
  attemptNo: number;
  strategy: StrategyId | string;
  outcome: StrategyOutcome;
}

export interface StrategyRouterExecutionResult {
  finalOutcome: StrategyOutcome;
  finalRawResult: ApplyStrategyResult;
  attempts: StrategyAttemptRecord[];
  stoppedBecauseTimeout: boolean;
}

export type StrategyHandlerFn = (
  strategyId: StrategyId | string,
  context: { attemptNo: number; browserContextToken?: unknown }
) => Promise<StrategyOutcome | ApplyStrategyResult>;

const DIRECT_ATS_SOURCE_KEYS = new Set<ApplySourceKey>([
  'greenhouse',
  'lever',
  'ashby',
  'workable',
]);

const BOARD_SOURCE_KEYS = new Set<ApplySourceKey>([
  'linkedin',
  'naukri',
  'foundit',
  'instahyre',
  'wellfound',
]);

function hasValidHttpApplyUrl(url: string | null | undefined): boolean {
  const trimmed = (url ?? '').trim();
  if (!trimmed || /^mailto:/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function hasValidEmail(email: string | null | undefined, applyUrl?: string | null): boolean {
  if ((email ?? '').trim().includes('@')) return true;
  return /^mailto:[^@\s]+@[^@\s]+/i.test((applyUrl ?? '').trim());
}

export function primaryStrategyFor(
  job: Pick<NormalizedJobRecord, 'source' | 'applyUrl' | 'applyMethod' | 'applyEmail'>,
  ctx: StrategyChainContext
): StrategyId {
  const sourceKey =
    ctx.sourceKey ??
    classifyJobSourceKey({
      source: job.source,
      applyUrl: job.applyUrl,
      applyMethod: job.applyMethod,
      applyEmail: job.applyEmail,
    });

  const webUrlAvailable = hasValidHttpApplyUrl(job.applyUrl);
  const emailAvailable = hasValidEmail(job.applyEmail, job.applyUrl);

  if (sourceKey === 'email') {
    if (ctx.mailConfigured && emailAvailable) return 'email';
    if (webUrlAvailable) return 'external_form';
    return 'fallback_assisted';
  }

  if (BOARD_SOURCE_KEYS.has(sourceKey)) {
    return 'board_easy_apply';
  }

  if (DIRECT_ATS_SOURCE_KEYS.has(sourceKey)) {
    return 'ats_hosted_form';
  }

  if (webUrlAvailable) {
    return 'external_form';
  }

  if (emailAvailable && ctx.mailConfigured) {
    return 'email';
  }

  return 'fallback_assisted';
}

/**
 * AA-003: Build an ordered, deduplicated strategy fallback chain for a job.
 */
export function buildChain(
  job: Pick<NormalizedJobRecord, 'source' | 'applyUrl' | 'applyMethod' | 'applyEmail'>,
  ctx: StrategyChainContext
): StrategyId[] {
  const primary = primaryStrategyFor(job, ctx);
  const webUrlAvailable = hasValidHttpApplyUrl(job.applyUrl);
  const emailAvailable = hasValidEmail(job.applyEmail, job.applyUrl);

  const rawChain: StrategyId[] = [
    primary,
    ...(webUrlAvailable ? (['external_form', 'board_easy_apply'] as StrategyId[]) : []),
    ...(emailAvailable && ctx.mailConfigured ? (['email'] as StrategyId[]) : []),
  ];

  const deduped: StrategyId[] = [];
  for (const id of rawChain) {
    if (!deduped.includes(id)) {
      deduped.push(id);
    }
  }
  return deduped;
}

function isStrategyOutcome(value: StrategyOutcome | ApplyStrategyResult): value is StrategyOutcome {
  return 'terminal' in value && 'fieldsFound' in value && 'durationMs' in value;
}

export function normalizeStrategyOutcome(
  strategyId: StrategyId | string,
  result: StrategyOutcome | ApplyStrategyResult,
  durationMs: number,
  options?: { sourceKey?: ApplySourceKey; nowIso?: string; dryRun?: boolean }
): StrategyOutcome {
  const nowIso = options?.nowIso ?? new Date().toISOString();

  if (isStrategyOutcome(result)) {
    // Enforce AA-003 rule: duplicate_application mid-chain is terminal & historically applied
    if (result.reason === 'duplicate_application') {
      return {
        ...result,
        status: 'applied',
        terminal: true,
        confirmation: result.confirmation ?? {
          type: 'duplicate_historical',
          detail: 'Previously submitted application detected mid-chain.',
          confirmedAt: nowIso,
        },
        durationMs: result.durationMs || durationMs,
      };
    }
    return {
      ...result,
      durationMs: result.durationMs || durationMs,
    };
  }

  const filledKeys = Object.keys(result.filledFields ?? {}).filter(
    (k) => !k.startsWith('__')
  );
  const screenshotIds = (result.screenshots ?? []).map((s) => s.imagePath || s.label);

  if (result.status === 'success') {
    return {
      strategyId: result.strategyId || strategyId,
      status: 'applied',
      reason: null,
      terminal: true,
      confirmation: {
        type: options?.dryRun ? 'dry_run' : 'strategy_success',
        detail: result.message,
        confirmedAt: nowIso,
      },
      fieldsFound: filledKeys.length,
      fieldsFilled: filledKeys.length,
      fieldsFailed: [],
      answers: result.answeredQuestions ?? [],
      screenshotIds,
      durationMs,
      rawResult: result,
    };
  }

  const rawText = [result.challengeDetected, result.message, result.humanPrompt]
    .filter(Boolean)
    .join(' ');
  const reasonCode = classifyFailureReasonCode(rawText, {
    status: result.requiresFinalReview ? 'review_pending' : result.status,
    sourceKey: options?.sourceKey,
  });

  if (reasonCode === 'duplicate_application') {
    return {
      strategyId: result.strategyId || strategyId,
      status: 'applied',
      reason: 'duplicate_application',
      terminal: true,
      confirmation: {
        type: 'duplicate_historical',
        detail: result.message,
        confirmedAt: nowIso,
      },
      fieldsFound: filledKeys.length,
      fieldsFilled: filledKeys.length,
      fieldsFailed: [],
      answers: result.answeredQuestions ?? [],
      screenshotIds,
      durationMs,
      rawResult: result,
    };
  }

  if (reasonCode) {
    const policy = getFailureReasonPolicy(reasonCode);
    return {
      strategyId: result.strategyId || strategyId,
      status: policy.uiBucket,
      reason: reasonCode,
      terminal: policy.terminal,
      confirmation: null,
      fieldsFound: filledKeys.length,
      fieldsFilled: filledKeys.length,
      fieldsFailed: reasonCode === 'form_field_required_unfilled' ? [result.message] : [],
      answers: result.answeredQuestions ?? [],
      screenshotIds,
      durationMs,
      rawResult: result,
    };
  }

  if (result.status === 'needs_human') {
    // Explicit human review, real question, or challenge is terminal unless it's a missing-form handoff
    const looksLikeNoForm =
      /no visible|did not expose|no submit button|no direct application form|external apply/i.test(
        rawText
      );
    if (looksLikeNoForm && !result.pendingQuestion && !result.challengeDetected) {
      return {
        strategyId: result.strategyId || strategyId,
        status: 'retryable',
        reason: 'no_visible_form',
        terminal: false,
        confirmation: null,
        fieldsFound: filledKeys.length,
        fieldsFilled: filledKeys.length,
        fieldsFailed: [],
        answers: result.answeredQuestions ?? [],
        screenshotIds,
        durationMs,
        rawResult: result,
      };
    }

    return {
      strategyId: result.strategyId || strategyId,
      status: 'review',
      reason: result.requiresFinalReview ? 'awaiting_approval' : null,
      terminal: true,
      confirmation: null,
      fieldsFound: filledKeys.length,
      fieldsFilled: filledKeys.length,
      fieldsFailed: [],
      answers: result.answeredQuestions ?? [],
      screenshotIds,
      durationMs,
      rawResult: result,
    };
  }

  return {
    strategyId: result.strategyId || strategyId,
    status: 'retryable',
    reason: null,
    terminal: false,
    confirmation: null,
    fieldsFound: filledKeys.length,
    fieldsFilled: filledKeys.length,
    fieldsFailed: [],
    answers: result.answeredQuestions ?? [],
    screenshotIds,
    durationMs,
    rawResult: result,
  };
}

function outcomeToApplyStrategyResult(outcome: StrategyOutcome): ApplyStrategyResult {
  if (outcome.rawResult) {
    if (outcome.reason === 'duplicate_application' && outcome.status === 'applied') {
      return {
        ...outcome.rawResult,
        status: 'success',
        message:
          outcome.confirmation?.detail ||
          outcome.rawResult.message ||
          'Already applied to this role historically.',
      };
    }
    return outcome.rawResult;
  }

  if (outcome.status === 'applied') {
    return {
      status: 'success',
      strategyId: String(outcome.strategyId),
      message: outcome.confirmation?.detail || `Submitted via ${outcome.strategyId}.`,
      filledFields: {},
      answeredQuestions: outcome.answers,
      screenshots: [],
    };
  }

  if (outcome.status === 'review') {
    return {
      status: 'needs_human',
      strategyId: String(outcome.strategyId),
      message: String(outcome.reason ?? 'Requires human review.'),
      humanPrompt: String(outcome.reason ?? 'Requires human review.'),
      requiresFinalReview:
        outcome.reason === 'awaiting_approval' ||
        outcome.reason === 'linkedin_auto_send_disabled',
      filledFields: {},
      answeredQuestions: outcome.answers,
      screenshots: [],
    };
  }

  return {
    status: 'failed',
    strategyId: String(outcome.strategyId),
    message: String(outcome.reason ?? 'Application strategy failed.'),
    filledFields: {},
    answeredQuestions: outcome.answers,
    screenshots: [],
  };
}

export function resolveStrategyFromList(
  strategyId: StrategyId,
  strategies: ApplyStrategy[],
  job: NormalizedJobRecord,
  sourceKey: ApplySourceKey
): ApplyStrategy | null {
  if (strategyId === 'email') {
    return strategies.find((s) => s.id === 'email_apply' || s.id === 'email') ?? null;
  }
  if (strategyId === 'board_easy_apply') {
    return strategies.find((s) => s.id === 'board_easy_apply') ?? null;
  }
  if (strategyId === 'ats_hosted_form') {
    return strategies.find((s) => s.id === 'ats_hosted_form') ?? null;
  }
  if (strategyId === 'external_form') {
    return (
      strategies.find((s) => s.id === 'external_form') ??
      strategies.find((s) => s.id === 'ats_hosted_form' && s.canHandle(job, sourceKey)) ??
      strategies.find((s) => s.id === 'fallback_assisted') ??
      strategies.find((s) => s.id === 'ats_hosted_form') ??
      null
    );
  }
  if (strategyId === 'fallback_assisted') {
    return strategies.find((s) => s.id === 'fallback_assisted') ?? null;
  }
  return strategies.find((s) => s.canHandle(job, sourceKey)) ?? null;
}

export class StrategyRouter {
  private readonly db: AutoApplyDb;
  private readonly maxAttempts: number;
  private readonly maxJobWallClockMs: number;
  private readonly nowFn: () => Date;

  constructor(options: {
    db: AutoApplyDb;
    maxAttempts?: number;
    maxJobWallClockMs?: number;
    nowFn?: () => Date;
  }) {
    this.db = options.db;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.maxJobWallClockMs = options.maxJobWallClockMs ?? 90_000;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  async execute(params: {
    job: Pick<NormalizedJobRecord, 'id' | 'source' | 'applyUrl' | 'applyMethod' | 'applyEmail'>;
    queueItemId?: number | null;
    sourceKey?: ApplySourceKey;
    mailConfigured: boolean;
    dryRun?: boolean;
    chainOverride?: Array<StrategyId | string>;
    executeStrategy: StrategyHandlerFn;
    createContextFn?: () => Promise<unknown>;
    closeContextFn?: (ctxToken: unknown) => Promise<void>;
  }): Promise<StrategyRouterExecutionResult> {
    const chain: Array<StrategyId | string> =
      params.chainOverride && params.chainOverride.length > 0
        ? params.chainOverride
        : buildChain(params.job, {
            sourceKey: params.sourceKey,
            mailConfigured: params.mailConfigured,
          });

    const startedAtMs = this.nowFn().getTime();
    const attempts: StrategyAttemptRecord[] = [];
    let stoppedBecauseTimeout = false;
    let lastOutcome: StrategyOutcome | null = null;

    const maxTries = Math.min(this.maxAttempts, chain.length);

    for (let i = 0; i < maxTries; i++) {
      const elapsedTotal = this.nowFn().getTime() - startedAtMs;
      if (i > 0 && elapsedTotal >= this.maxJobWallClockMs) {
        stoppedBecauseTimeout = true;
        break;
      }

      const strategyId = chain[i];
      const attemptNo = i + 1;
      const attemptStartMs = this.nowFn().getTime();
      let browserContextToken: unknown = undefined;
      let outcome: StrategyOutcome;

      try {
        // Fresh isolated context per attempt — never reuse a context after an error
        if (params.createContextFn) {
          browserContextToken = await params.createContextFn();
        }
        const raw = await params.executeStrategy(strategyId, {
          attemptNo,
          browserContextToken,
        });
        const durationMs = Math.max(0, this.nowFn().getTime() - attemptStartMs);
        outcome = normalizeStrategyOutcome(strategyId, raw, durationMs, {
          sourceKey: params.sourceKey,
          nowIso: this.nowFn().toISOString(),
          dryRun: params.dryRun,
        });
      } catch (err) {
        const durationMs = Math.max(0, this.nowFn().getTime() - attemptStartMs);
        const msg = err instanceof Error ? err.message : String(err);
        const code = classifyFailureReasonCode(msg, {
          status: 'failed',
          sourceKey: params.sourceKey,
        });
        const policy = code ? getFailureReasonPolicy(code) : null;
        outcome = {
          strategyId,
          status: policy?.uiBucket ?? 'retryable',
          reason: code ?? msg,
          terminal: policy?.terminal ?? false,
          confirmation: null,
          fieldsFound: 0,
          fieldsFilled: 0,
          fieldsFailed: [msg],
          answers: [],
          screenshotIds: [],
          durationMs,
          rawResult: {
            status: 'failed',
            strategyId: String(strategyId),
            message: msg,
            filledFields: {},
            answeredQuestions: [],
            screenshots: [],
          },
        };
      } finally {
        if (params.closeContextFn && browserContextToken !== undefined) {
          try {
            await params.closeContextFn(browserContextToken);
          } catch {
            // Swallow cleanup errors so original attempt outcome is preserved
          }
        }
      }

      this.recordAttemptRow({
        queueItemId: params.queueItemId ?? null,
        jobId: params.job.id,
        attemptNo,
        strategy: String(strategyId),
        outcome,
      });

      attempts.push({ attemptNo, strategy: strategyId, outcome });
      lastOutcome = outcome;

      // Never fallback after success, and stop immediately on any terminal outcome
      if (outcome.status === 'applied' || outcome.terminal) {
        break;
      }
    }

    const finalOutcome: StrategyOutcome = lastOutcome ?? {
      strategyId: chain[0] ?? 'fallback_assisted',
      status: 'blocked',
      reason: 'unsupported_portal',
      terminal: true,
      confirmation: null,
      fieldsFound: 0,
      fieldsFilled: 0,
      fieldsFailed: [],
      answers: [],
      screenshotIds: [],
      durationMs: Math.max(0, this.nowFn().getTime() - startedAtMs),
    };

    return {
      finalOutcome,
      finalRawResult: outcomeToApplyStrategyResult(finalOutcome),
      attempts,
      stoppedBecauseTimeout,
    };
  }

  private recordAttemptRow(params: {
    queueItemId: number | null;
    jobId: number;
    attemptNo: number;
    strategy: string;
    outcome: StrategyOutcome;
  }): void {
    this.db
      .insert(applyAttemptsTable)
      .values({
        queueItemId: params.queueItemId,
        jobId: params.jobId,
        attemptNo: params.attemptNo,
        strategy: params.strategy,
        status: params.outcome.status,
        reason: params.outcome.reason ? String(params.outcome.reason) : null,
        durationMs: params.outcome.durationMs,
        fieldsFound: params.outcome.fieldsFound,
        fieldsFilled: params.outcome.fieldsFilled,
        fieldsFailedJson: JSON.stringify(params.outcome.fieldsFailed ?? []),
        confirmationJson: params.outcome.confirmation
          ? JSON.stringify(params.outcome.confirmation)
          : null,
        screenshotIdsJson: JSON.stringify(params.outcome.screenshotIds ?? []),
        createdAt: this.nowFn().toISOString(),
      })
      .run();
  }
}

export function buildStrategyContextForAttempt(
  base: ApplyStrategyContext
): ApplyStrategyContext {
  return {
    ...base,
    humanAnswers: { ...base.humanAnswers },
  };
}
