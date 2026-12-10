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

export interface PlainEnglishFailure {
  category: FailureCategory;
  title: string;
  simpleReason: string;
  whatToDo: string;
  rawDetail: string;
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

/**
 * Translates raw technical Playwright, network, ATS, or SMTP errors into
 * clear, everyday plain-English explanations so users immediately understand
 * why an application failed and what they can do next.
 */
export function explainApplyFailure(
  rawError: string | null | undefined,
  context?: { company?: string; title?: string }
): PlainEnglishFailure {
  const raw = cleanRawError(rawError);
  const company = context?.company?.trim() || 'the company';

  if (!raw) {
    return {
      category: 'other',
      title: 'Application could not be completed',
      simpleReason: `Auto-Apply could not finish submitting this application on ${company}'s website.`,
      whatToDo: 'Click Retry to try again, or open the job link and apply with your saved tailored resume.',
      rawDetail: 'No technical details were recorded.',
    };
  }

  // 1. Missing SMTP / Gmail setup for email-only applications
  if (
    /smtp|gmail.*not configured|gmail access token|must be configured in settings/i.test(raw)
  ) {
    return {
      category: 'email_setup',
      title: 'Email sending is not set up yet',
      simpleReason: `${company} accepts applications by email, but your Gmail or SMTP email account isn't connected in Settings yet.`,
      whatToDo: 'Connect Gmail or SMTP in Settings to auto-send email applications, or open the job link to apply directly.',
      rawDetail: raw,
    };
  }

  // 2. Closed / expired posting (404 / closed banner)
  if (/closed posting|posting is closed|http 404|no longer accepting|position has been filled/i.test(raw)) {
    return {
      category: 'closed_job',
      title: 'This job posting is already closed',
      simpleReason: `${company} has closed this opening or removed the application page.`,
      whatToDo: 'No action needed — you can dismiss this item and focus on active roles.',
      rawDetail: raw,
    };
  }

  // 3. CAPTCHA / Cloudflare / OTP / security challenge
  if (/captcha|cloudflare|turnstile|otp|2fa|security check|human verification/i.test(raw)) {
    return {
      category: 'captcha',
      title: 'Website asked for a human security check',
      simpleReason: `${company}'s application page showed a CAPTCHA or security check that only a real person can solve.`,
      whatToDo: 'Click Open Job Page to finish the quick check and submit with your saved tailored resume.',
      rawDetail: raw,
    };
  }

  // 4. Login wall / sign-in required
  if (/sign-?in|log\s*in|account required|authentication required|session/i.test(raw)) {
    return {
      category: 'login_wall',
      title: 'Website requires you to sign in first',
      simpleReason: `${company}'s career portal requires a personal account login before showing the application form.`,
      whatToDo: 'Open the job page, sign in once, and attach your saved tailored resume.',
      rawDetail: raw,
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
    };
  }

  // 6. Page redirected mid-fill (Playwright execution context destroyed)
  if (/execution context was destroyed|frame was detached|cannot find context|navigation/i.test(raw)) {
    return {
      category: 'browser_navigation',
      title: 'The job page redirected while loading',
      simpleReason: `${company}'s website jumped to another page before Auto-Apply could finish reading the application form.`,
      whatToDo: 'Click Retry — Auto-Apply now waits for redirects before filling the form.',
      rawDetail: raw,
    };
  }

  // 7. Specific required form field failed or timed out
  if (
    /required field|could not be filled|locator\.fill|value did not stick|validation blocked|validation errors|required radio|checkbox remained unchecked/i.test(
      raw
    )
  ) {
    const fieldName = extractFieldName(raw);
    return {
      category: 'form_field',
      title: fieldName
        ? `Could not fill the "${fieldName}" box`
        : 'A required form field could not be filled',
      simpleReason: fieldName
        ? `${company}'s form has a required "${fieldName}" field that didn't accept the value automatically.`
        : `${company}'s form has a required question or box that blocked submission.`,
      whatToDo: fieldName
        ? `Check "${fieldName}" in Apply Details, then click Retry or open the job link to finish.`
        : 'Click Retry, or open the job link to complete the highlighted field manually.',
      rawDetail: raw,
    };
  }

  // 8. Rate limit / daily cap
  if (/rate limit|per-minute limit|daily cap|too many requests|429|quota/i.test(raw)) {
    return {
      category: 'rate_limit',
      title: 'Paused for safe speed limits',
      simpleReason: 'Auto-Apply paused briefly so job sites do not block your applications for going too fast.',
      whatToDo: 'Wait a minute and click Retry — Auto-Apply also auto-waits on limits during full runs.',
      rawDetail: raw,
    };
  }

  // 9. Missing / non-standard application form on page
  if (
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
    };
  }

  // 11. Duplicate guard
  if (/duplicate/i.test(raw)) {
    return {
      category: 'other',
      title: 'Already applied to this role',
      simpleReason: `Auto-Apply stopped this one to avoid sending a duplicate application to ${company}.`,
      whatToDo: 'No action needed — your existing application is already tracked.',
      rawDetail: raw,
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
  };
}
