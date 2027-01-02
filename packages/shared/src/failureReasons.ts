import type {
  ApplyFailureReasonCode,
  ApplyQueueItemRecord,
  ApplyUiBucket,
  TerminalReason,
} from './types';

export type FailureCategory =
  | 'email_setup'
  | 'resume_upload'
  | 'form_field'
  | 'login_wall'
  | 'captcha'
  | 'closed_job'
  | 'site_timeout'
  | 'rate_limit'
  | 'missing_form'
  | 'browser_navigation'
  | 'other';

export type FailureNextAction =
  | 'human_handoff'
  | 'approval_queue'
  | 'next_strategy'
  | 'external_form'
  | 'same_strategy_retry'
  | 'requeue_with_delay'
  | 'log_only'
  | 'skip';

export interface FailureReasonPolicy {
  code: ApplyFailureReasonCode;
  uiBucket: ApplyUiBucket;
  terminal: boolean;
  nextAction: FailureNextAction;
  isTechnicalFailure: boolean;
}

export interface PlainEnglishFailure {
  category: FailureCategory;
  title: string;
  simpleReason: string;
  whatToDo: string;
  rawDetail: string;
  reasonCode?: ApplyFailureReasonCode | null;
  uiBucket: ApplyUiBucket;
  terminal: boolean;
}

/**
 * Exhaustive mapping table for every ApplyFailureReasonCode (AA-002).
 * Governs both strategy router control flow (terminal vs retryable) and
 * the 3-bucket UI counters (Applied / Needs You / Failed).
 */
export const FAILURE_REASON_POLICY_MAP: Record<ApplyFailureReasonCode, FailureReasonPolicy> = {
  captcha: {
    code: 'captcha',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  interactive_captcha: {
    code: 'interactive_captcha',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  security_verification: {
    code: 'security_verification',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  legal_consent: {
    code: 'legal_consent',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: false,
  },
  salary_required_but_blank: {
    code: 'salary_required_but_blank',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: false,
  },
  account_required: {
    code: 'account_required',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  linkedin_auto_send_disabled: {
    code: 'linkedin_auto_send_disabled',
    uiBucket: 'review',
    terminal: true,
    nextAction: 'approval_queue',
    isTechnicalFailure: false,
  },
  awaiting_approval: {
    code: 'awaiting_approval',
    uiBucket: 'review',
    terminal: true,
    nextAction: 'approval_queue',
    isTechnicalFailure: false,
  },
  duplicate_application: {
    code: 'duplicate_application',
    uiBucket: 'applied',
    terminal: true,
    nextAction: 'skip',
    isTechnicalFailure: false,
  },
  job_closed: {
    code: 'job_closed',
    uiBucket: 'review',
    terminal: true,
    nextAction: 'skip',
    isTechnicalFailure: false,
  },
  mail_not_configured: {
    code: 'mail_not_configured',
    uiBucket: 'review',
    terminal: true,
    nextAction: 'approval_queue',
    isTechnicalFailure: false,
  },
  unsupported_portal: {
    code: 'unsupported_portal',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  submit_button_not_found: {
    code: 'submit_button_not_found',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'next_strategy',
    isTechnicalFailure: true,
  },
  no_visible_form: {
    code: 'no_visible_form',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'external_form',
    isTechnicalFailure: true,
  },
  execution_context_destroyed: {
    code: 'execution_context_destroyed',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'same_strategy_retry',
    isTechnicalFailure: true,
  },
  navigation: {
    code: 'navigation',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'same_strategy_retry',
    isTechnicalFailure: true,
  },
  rate_limit: {
    code: 'rate_limit',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'requeue_with_delay',
    isTechnicalFailure: false,
  },
  http_429: {
    code: 'http_429',
    uiBucket: 'retryable',
    terminal: false,
    nextAction: 'requeue_with_delay',
    isTechnicalFailure: false,
  },
  form_field_required_unfilled: {
    code: 'form_field_required_unfilled',
    uiBucket: 'blocked',
    terminal: true,
    nextAction: 'human_handoff',
    isTechnicalFailure: true,
  },
  form_field_optional_unfilled: {
    code: 'form_field_optional_unfilled',
    uiBucket: 'applied',
    terminal: false,
    nextAction: 'log_only',
    isTechnicalFailure: false,
  },
};

export function getFailureReasonPolicy(code: ApplyFailureReasonCode): FailureReasonPolicy {
  return FAILURE_REASON_POLICY_MAP[code];
}

export function isTerminalReasonCode(code: string | null | undefined): code is TerminalReason {
  if (!code) return false;
  const policy = FAILURE_REASON_POLICY_MAP[code as ApplyFailureReasonCode];
  return Boolean(policy?.terminal);
}

function cleanRawError(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/\s+/g, ' ').trim();
}

function extractFieldName(raw: string): string | null {
  const quoted = raw.match(/Required field\s+["“]([^"”]{1,60})["”]/i);
  if (quoted?.[1]) return quoted[1].trim();
  const radio = raw.match(/Required radio selection\s+["“]([^"”]{1,60})["”]/i);
  if (radio?.[1]) return radio[1].trim();
  return null;
}

export function classifyFailureReasonCode(
  rawError: string | null | undefined,
  context?: { status?: string; sourceKey?: string }
): ApplyFailureReasonCode | null {
  const raw = cleanRawError(rawError);
  const lower = raw.toLowerCase();
  const status = (context?.status ?? '').toLowerCase();

  // Direct canonical code match
  if (lower in FAILURE_REASON_POLICY_MAP) {
    return lower as ApplyFailureReasonCode;
  }

  // LinkedIn manual-approval / auto-send-off path
  if (
    /linkedin_auto_send_disabled|linkedin auto-?send.*(?:off|disabled)|assisted mode.*linkedin/i.test(
      raw
    ) ||
    (context?.sourceKey === 'linkedin' &&
      (status === 'review_pending' ||
        status === 'awaiting_approval' ||
        /awaiting_approval|review.*before.*submit/i.test(raw)))
  ) {
    return 'linkedin_auto_send_disabled';
  }

  if (status === 'review_pending' || status === 'awaiting_approval' || /awaiting_approval|review_first/i.test(raw)) {
    return 'awaiting_approval';
  }

  if (/smtp|gmail.*not configured|gmail access token|must be configured in settings|mail_not_configured|email-only opening requires/i.test(raw)) {
    return 'mail_not_configured';
  }

  if (/duplicate/i.test(raw)) {
    return 'duplicate_application';
  }

  if (/closed posting|posting is closed|http 404|no longer accepting|position has been filled|job_closed/i.test(raw)) {
    return 'job_closed';
  }

  if (/interactive_captcha|interactive.*captcha/i.test(raw)) {
    return 'interactive_captcha';
  }
  if (/cloudflare|turnstile|otp|2fa|security verification|security check|human verification/i.test(raw)) {
    return 'security_verification';
  }
  if (/captcha/i.test(raw)) {
    return 'captcha';
  }

  if (/legal_consent|legal consent|terms of service|privacy consent|acknowledge.*consent/i.test(raw)) {
    return 'legal_consent';
  }

  if (/salary_required_but_blank|salary.*required.*blank|compensation.*required/i.test(raw)) {
    return 'salary_required_but_blank';
  }

  if (/account_required|sign-?in|log\s*in|account required|authentication required|session/i.test(raw)) {
    return 'account_required';
  }

  if (/execution context was destroyed|frame was detached|cannot find context/i.test(raw)) {
    return 'execution_context_destroyed';
  }

  if (/\bnavigation\b|redirected while loading/i.test(raw)) {
    return 'navigation';
  }

  if (/\b429\b|http_429|too many requests/i.test(raw)) {
    return 'http_429';
  }

  if (/rate limit|per-minute limit|daily cap|domain cooldown|pacer budget/i.test(raw)) {
    return 'rate_limit';
  }

  if (/submit_button_not_found|submit button was not found|no submit button/i.test(raw)) {
    return 'submit_button_not_found';
  }

  if (/no_visible_form|no visible .*form|did not expose visible form/i.test(raw)) {
    return 'no_visible_form';
  }

  if (/form_field_optional_unfilled/i.test(raw)) {
    return 'form_field_optional_unfilled';
  }

  if (
    /form_field_required_unfilled|required field|could not be filled|locator\.fill|value did not stick|validation blocked|validation errors|required radio|checkbox remained unchecked/i.test(
      raw
    )
  ) {
    return 'form_field_required_unfilled';
  }

  if (/unsupported_portal|custom portal|malformed application url/i.test(raw)) {
    return 'unsupported_portal';
  }

  return null;
}

export interface QueueItemBucketClassification {
  uiBucket: ApplyUiBucket;
  reasonCode: ApplyFailureReasonCode | null;
  terminal: boolean;
  isTechnicalFailure: boolean;
}

export function classifyQueueItemBucket(
  item: Pick<ApplyQueueItemRecord, 'status' | 'lastError' | 'humanPrompt' | 'sourceKey' | 'attemptCount'>
): QueueItemBucketClassification {
  const status = String(item.status || '').toLowerCase();
  const raw = item.lastError || item.humanPrompt || '';

  if (status === 'succeeded' || status === 'dry_run') {
    return {
      uiBucket: 'applied',
      reasonCode: null,
      terminal: true,
      isTechnicalFailure: false,
    };
  }

  // Waiting for human review / approval is NEVER a technical failure
  if (status === 'review_pending' || status === 'awaiting_approval') {
    const code =
      item.sourceKey === 'linkedin'
        ? 'linkedin_auto_send_disabled'
        : classifyFailureReasonCode(raw, { status, sourceKey: item.sourceKey }) ?? 'awaiting_approval';
    return {
      uiBucket: 'review',
      reasonCode: code,
      terminal: true,
      isTechnicalFailure: false,
    };
  }

  if (status === 'needs_human') {
    const code = classifyFailureReasonCode(raw, { status, sourceKey: item.sourceKey });
    const policy = code ? getFailureReasonPolicy(code) : null;
    // LinkedIn manual handoffs land in review; all needs_human items stay out of "Failed"
    const uiBucket: ApplyUiBucket =
      policy?.uiBucket === 'review' ? 'review' : 'review';
    return {
      uiBucket,
      reasonCode: code,
      terminal: true,
      isTechnicalFailure: false,
    };
  }

  if (status === 'cancelled') {
    const code = classifyFailureReasonCode(raw, { status, sourceKey: item.sourceKey });
    if (code === 'duplicate_application') {
      return {
        uiBucket: 'applied',
        reasonCode: code,
        terminal: true,
        isTechnicalFailure: false,
      };
    }
    return {
      uiBucket: 'review',
      reasonCode: code,
      terminal: true,
      isTechnicalFailure: false,
    };
  }

  if (status === 'queued') {
    if (item.attemptCount > 0 && raw.trim()) {
      const code = classifyFailureReasonCode(raw, { status, sourceKey: item.sourceKey });
      const policy = code ? getFailureReasonPolicy(code) : null;
      if (policy) {
        return {
          uiBucket: policy.uiBucket,
          reasonCode: code,
          terminal: policy.terminal,
          isTechnicalFailure: policy.uiBucket === 'blocked' && policy.isTechnicalFailure,
        };
      }
      return {
        uiBucket: 'retryable',
        reasonCode: null,
        terminal: false,
        isTechnicalFailure: false,
      };
    }
    return {
      uiBucket: 'retryable',
      reasonCode: null,
      terminal: false,
      isTechnicalFailure: false,
    };
  }

  if (status === 'failed') {
    const code = classifyFailureReasonCode(raw, { status, sourceKey: item.sourceKey });
    if (code) {
      const policy = getFailureReasonPolicy(code);
      return {
        uiBucket: policy.uiBucket,
        reasonCode: code,
        terminal: policy.terminal,
        isTechnicalFailure: policy.uiBucket === 'blocked' && policy.isTechnicalFailure,
      };
    }
    return {
      uiBucket: 'blocked',
      reasonCode: null,
      terminal: true,
      isTechnicalFailure: true,
    };
  }

  return {
    uiBucket: 'retryable',
    reasonCode: null,
    terminal: false,
    isTechnicalFailure: false,
  };
}

/**
 * AA-002: Returns true ONLY for items in the `blocked` bucket with a technical failure reason.
 * `needs_human`, `review_pending`, `awaiting_approval`, LinkedIn manual invites, and
 * unconfigured email-only roles are never counted as failed.
 */
export function isFailedOrErroredQueueItem(
  item: Pick<ApplyQueueItemRecord, 'status' | 'lastError' | 'humanPrompt' | 'sourceKey' | 'attemptCount'>
): boolean {
  const classified = classifyQueueItemBucket(item);
  return classified.uiBucket === 'blocked' && classified.isTechnicalFailure;
}

/**
 * Translates raw technical Playwright, network, ATS, or SMTP errors into
 * clear, everyday plain-English explanations so users immediately understand
 * why an application failed and what they can do next.
 */
export function explainApplyFailure(
  rawError: string | null | undefined,
  context?: { company?: string; title?: string; status?: string; sourceKey?: string }
): PlainEnglishFailure {
  const raw = cleanRawError(rawError);
  const company = context?.company?.trim() || 'the company';
  const reasonCode = classifyFailureReasonCode(raw, {
    status: context?.status,
    sourceKey: context?.sourceKey,
  });
  const policy = reasonCode ? getFailureReasonPolicy(reasonCode) : null;
  const uiBucket: ApplyUiBucket = policy?.uiBucket ?? 'blocked';
  const terminal = policy?.terminal ?? true;

  if (!raw) {
    return {
      category: 'other',
      title: 'Application could not be completed',
      simpleReason: `Auto-Apply could not finish submitting this application on ${company}'s website.`,
      whatToDo: 'Click Retry to try again, or open the job link and apply with your saved tailored resume.',
      rawDetail: 'No technical details were recorded.',
      reasonCode,
      uiBucket,
      terminal,
    };
  }

  // 1. Missing SMTP / Gmail setup for email-only applications
  if (
    reasonCode === 'mail_not_configured' ||
    /smtp|gmail.*not configured|gmail access token|must be configured in settings/i.test(raw)
  ) {
    return {
      category: 'email_setup',
      title: 'Email sending is not set up yet',
      simpleReason: `${company} accepts applications by email, but your Gmail or SMTP email account isn't connected in Settings yet.`,
      whatToDo: 'Connect Gmail or SMTP in Settings to auto-send email applications, or open the job link to apply directly.',
      rawDetail: raw,
      reasonCode: 'mail_not_configured',
      uiBucket: 'review',
      terminal: true,
    };
  }

  // 1b. LinkedIn assisted / awaiting approval
  if (reasonCode === 'linkedin_auto_send_disabled' || reasonCode === 'awaiting_approval') {
    return {
      category: 'other',
      title: 'Waiting for your review before sending',
      simpleReason:
        reasonCode === 'linkedin_auto_send_disabled'
          ? `LinkedIn automatic sending is turned off by default, so ${company}'s application is waiting for your approval.`
          : `${company}'s application is paused for your final review before submission.`,
      whatToDo: 'Open Needs Review to approve or finish submitting in one click.',
      rawDetail: raw,
      reasonCode,
      uiBucket: 'review',
      terminal: true,
    };
  }

  // 2. Closed / expired posting (404 / closed banner)
  if (
    reasonCode === 'job_closed' ||
    /closed posting|posting is closed|http 404|no longer accepting|position has been filled/i.test(raw)
  ) {
    return {
      category: 'closed_job',
      title: 'This job posting is already closed',
      simpleReason: `${company} has closed this opening or removed the application page.`,
      whatToDo: 'No action needed — you can dismiss this item and focus on active roles.',
      rawDetail: raw,
      reasonCode: 'job_closed',
      uiBucket: 'review',
      terminal: true,
    };
  }

  // 3. CAPTCHA / Cloudflare / OTP / security challenge
  if (
    reasonCode === 'captcha' ||
    reasonCode === 'interactive_captcha' ||
    reasonCode === 'security_verification' ||
    /captcha|cloudflare|turnstile|otp|2fa|security check|human verification/i.test(raw)
  ) {
    return {
      category: 'captcha',
      title: 'Website asked for a human security check',
      simpleReason: `${company}'s application page showed a CAPTCHA or security check that only a real person can solve.`,
      whatToDo: 'Click Open Job Page to finish the quick check and submit with your saved tailored resume.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'captcha',
      uiBucket: 'blocked',
      terminal: true,
    };
  }

  // 4. Login wall / sign-in required
  if (
    reasonCode === 'account_required' ||
    /sign-?in|log\s*in|account required|authentication required|session/i.test(raw)
  ) {
    return {
      category: 'login_wall',
      title: 'Website requires you to sign in first',
      simpleReason: `${company}'s career portal requires a personal account login before showing the application form.`,
      whatToDo: 'Open the job page, sign in once, and attach your saved tailored resume.',
      rawDetail: raw,
      reasonCode: 'account_required',
      uiBucket: 'blocked',
      terminal: true,
    };
  }

  // 5. Resume file upload didn't verify
  if (/resume upload|cover letter upload|file input remained empty|attach your resume/i.test(raw)) {
    return {
      category: 'resume_upload',
      title: 'Resume file did not attach automatically',
      simpleReason: `${company}'s upload button did not confirm that the resume PDF finished attaching.`,
      whatToDo: 'Click Retry to try uploading again, or open the job page and attach your downloaded PDF directly.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'form_field_required_unfilled',
      uiBucket: 'blocked',
      terminal: true,
    };
  }

  // 6. Page redirected mid-fill (Playwright execution context destroyed)
  if (
    reasonCode === 'execution_context_destroyed' ||
    reasonCode === 'navigation' ||
    /execution context was destroyed|frame was detached|cannot find context|navigation/i.test(raw)
  ) {
    return {
      category: 'browser_navigation',
      title: 'The job page redirected while loading',
      simpleReason: `${company}'s website jumped to another page before Auto-Apply could finish reading the application form.`,
      whatToDo: 'Click Retry — Auto-Apply now waits for redirects before filling the form.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'navigation',
      uiBucket: 'retryable',
      terminal: false,
    };
  }

  // 7. Specific required form field failed or timed out
  if (
    reasonCode === 'form_field_required_unfilled' ||
    reasonCode === 'legal_consent' ||
    reasonCode === 'salary_required_but_blank' ||
    /required field|could not be filled|locator\.fill|value did not stick|validation blocked|validation errors|required radio|checkbox remained unchecked/i.test(
      raw
    )
  ) {
    const fieldName = extractFieldName(raw);
    return {
      category: 'form_field',
      title: fieldName
        ? `Could not fill the "${fieldName}" box`
        : reasonCode === 'salary_required_but_blank'
          ? 'Expected salary is required on this form'
          : reasonCode === 'legal_consent'
            ? 'Legal or privacy consent requires your confirmation'
            : 'A required form field could not be filled',
      simpleReason: fieldName
        ? `${company}'s form has a required "${fieldName}" field that didn't accept the value automatically.`
        : `${company}'s form has a required question or box that blocked submission.`,
      whatToDo: fieldName
        ? `Check "${fieldName}" in Apply Details, then click Retry or open the job link to finish.`
        : 'Click Retry, or open the job link to complete the highlighted field manually.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'form_field_required_unfilled',
      uiBucket: 'blocked',
      terminal: true,
    };
  }

  // 8. Rate limit / daily cap (avoid overbroad "quota" matching generic ATS messages)
  if (
    reasonCode === 'rate_limit' ||
    reasonCode === 'http_429' ||
    /rate limit|per-minute limit|daily cap|too many requests|\b429\b/i.test(raw)
  ) {
    return {
      category: 'rate_limit',
      title: 'Paused for safe speed limits',
      simpleReason: 'Auto-Apply paused briefly so job sites do not block your applications for going too fast.',
      whatToDo: 'Wait a minute and click Retry — Auto-Apply also auto-waits on limits during full runs.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'rate_limit',
      uiBucket: 'retryable',
      terminal: false,
    };
  }

  // 9. Missing / non-standard application form on page
  if (
    reasonCode === 'no_visible_form' ||
    reasonCode === 'submit_button_not_found' ||
    reasonCode === 'unsupported_portal' ||
    /no visible .*form|submit button was not found|custom portal|malformed application url|did not expose visible form/i.test(
      raw
    )
  ) {
    return {
      category: 'missing_form',
      title: 'No direct application form found on this link',
      simpleReason: `The link opened ${company}'s general website or a custom portal without a standard application form.`,
      whatToDo: 'Open the job page directly to locate the Apply button and upload your tailored resume.',
      rawDetail: raw,
      reasonCode: reasonCode ?? 'no_visible_form',
      uiBucket: policy?.uiBucket ?? 'retryable',
      terminal: policy?.terminal ?? false,
    };
  }

  // 10. Website timeout / unreachable / DNS / SSL
  if (
    /timeout|timed out|err_name_not_resolved|err_connection|econnrefused|enotfound|fetch failed|net::err|http 5\d\d|http 403/i.test(
      raw
    )
  ) {
    return {
      category: 'site_timeout',
      title: 'The company website took too long or blocked access',
      simpleReason: `${company}'s website did not load in time or temporarily refused the connection.`,
      whatToDo: 'Click Retry in a moment, or open the job link in your browser.',
      rawDetail: raw,
      reasonCode,
      uiBucket: 'retryable',
      terminal: false,
    };
  }

  // 11. Duplicate guard
  if (reasonCode === 'duplicate_application' || /duplicate/i.test(raw)) {
    return {
      category: 'other',
      title: 'Already applied to this role',
      simpleReason: `Auto-Apply stopped this one to avoid sending a duplicate application to ${company}.`,
      whatToDo: 'No action needed — your existing application is already tracked.',
      rawDetail: raw,
      reasonCode: 'duplicate_application',
      uiBucket: 'applied',
      terminal: true,
    };
  }

  // Fallback: produce a clean, readable plain-English sentence without stack noise
  const trimmedClean = raw
    .replace(/Call log:[\s\S]*$/i, '')
    .replace(/locator\([^)]+\)/gi, 'a form field')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  return {
    category: 'other',
    title: 'Application could not be submitted automatically',
    simpleReason: trimmedClean
      ? `${company}'s site stopped the submission: ${trimmedClean}`
      : `${company}'s website did not complete the automatic submission.`,
    whatToDo: 'Click Retry to try once more, or open the job link and apply with your saved tailored resume.',
    rawDetail: raw,
    reasonCode,
    uiBucket,
    terminal,
  };
}
