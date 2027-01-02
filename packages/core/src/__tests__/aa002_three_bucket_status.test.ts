import { describe, expect, it } from 'vitest';
import {
  ApplyFailureReasonCodeSchema,
  FAILURE_REASON_POLICY_MAP,
  TerminalReasonSchema,
  classifyQueueItemBucket,
  explainApplyFailure,
  getFailureReasonPolicy,
  isFailedOrErroredQueueItem,
  isTerminalReasonCode,
  type ApplyQueueItemRecord,
} from '@autoapply/shared';

function makeQueueItem(
  overrides: Partial<ApplyQueueItemRecord> = {}
): Pick<
  ApplyQueueItemRecord,
  'status' | 'lastError' | 'humanPrompt' | 'sourceKey' | 'attemptCount'
> {
  return {
    status: 'queued',
    lastError: null,
    humanPrompt: null,
    sourceKey: 'greenhouse',
    attemptCount: 1,
    ...overrides,
  };
}

describe('AA-002: Three-bucket status model (applied / needs you / failed)', () => {
  it('failure_reason_mapping_table_is_exhaustive', () => {
    for (const code of ApplyFailureReasonCodeSchema.options) {
      const policy = getFailureReasonPolicy(code);
      expect(policy, `Missing policy mapping for reason code "${code}"`).toBeDefined();
      expect(policy.code).toBe(code);
      expect(['applied', 'review', 'blocked', 'retryable']).toContain(policy.uiBucket);
      expect(typeof policy.terminal).toBe('boolean');
      expect(typeof policy.isTechnicalFailure).toBe('boolean');
    }

    for (const terminalCode of TerminalReasonSchema.options) {
      expect(
        FAILURE_REASON_POLICY_MAP[terminalCode],
        `Missing policy mapping for terminal reason "${terminalCode}"`
      ).toBeDefined();
      expect(isTerminalReasonCode(terminalCode)).toBe(true);
    }

    // D16 regression check: generic ATS "quota" text must not misclassify as rate_limit
    const atsError = explainApplyFailure('Hiring team quota for this requisition was updated.');
    expect(atsError.reasonCode).not.toBe('rate_limit');
    expect(atsError.category).not.toBe('rate_limit');
  });

  it('needs_human_is_not_counted_as_failed', () => {
    const needsHumanItem = makeQueueItem({
      status: 'needs_human',
      humanPrompt: 'Please answer custom screening question: Notice period?',
      lastError: null,
    });
    const classified = classifyQueueItemBucket(needsHumanItem);
    expect(classified.uiBucket).toBe('review');
    expect(classified.isTechnicalFailure).toBe(false);
    expect(isFailedOrErroredQueueItem(needsHumanItem)).toBe(false);

    const reviewPendingItem = makeQueueItem({
      status: 'review_pending',
      humanPrompt: 'Review prepared application before submitting.',
    });
    expect(classifyQueueItemBucket(reviewPendingItem).uiBucket).toBe('review');
    expect(isFailedOrErroredQueueItem(reviewPendingItem)).toBe(false);

    const mailUnconfiguredItem = makeQueueItem({
      status: 'failed',
      sourceKey: 'email',
      lastError: 'SMTP or Gmail must be configured in Settings before sending email applications.',
    });
    expect(classifyQueueItemBucket(mailUnconfiguredItem).uiBucket).toBe('review');
    expect(isFailedOrErroredQueueItem(mailUnconfiguredItem)).toBe(false);

    // Genuine technical failure IS counted as failed
    const captchaBlockedItem = makeQueueItem({
      status: 'failed',
      lastError: 'captcha challenge detected on form submission',
    });
    expect(classifyQueueItemBucket(captchaBlockedItem).uiBucket).toBe('blocked');
    expect(isFailedOrErroredQueueItem(captchaBlockedItem)).toBe(true);
  });

  it('linkedin_awaiting_approval_lands_in_review_bucket', () => {
    const linkedinReviewItem = makeQueueItem({
      status: 'review_pending',
      sourceKey: 'linkedin',
      humanPrompt: 'LinkedIn auto-send is disabled; review before submitting.',
    });
    const classified = classifyQueueItemBucket(linkedinReviewItem);
    expect(classified.uiBucket).toBe('review');
    expect(classified.reasonCode).toBe('linkedin_auto_send_disabled');
    expect(isFailedOrErroredQueueItem(linkedinReviewItem)).toBe(false);

    const linkedinExplicitError = makeQueueItem({
      status: 'failed',
      sourceKey: 'linkedin',
      lastError: 'linkedin_auto_send_disabled: awaiting_approval',
    });
    const classifiedExplicit = classifyQueueItemBucket(linkedinExplicitError);
    expect(classifiedExplicit.uiBucket).toBe('review');
    expect(classifiedExplicit.reasonCode).toBe('linkedin_auto_send_disabled');
    expect(isFailedOrErroredQueueItem(linkedinExplicitError)).toBe(false);
  });
});
