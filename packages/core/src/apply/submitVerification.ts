const TELEMETRY_URL_PATTERNS: RegExp[] = [
  /google-analytics\.com/i,
  /googletagmanager\.com/i,
  /analytics\.google\.com/i,
  /segment\.(?:io|com)/i,
  /sentry\.io/i,
  /doubleclick\.net/i,
  /hotjar\.(?:com|io)/i,
  /intercom\.(?:io|com)/i,
  /hsforms\.com|hubspot\.com|hscollectedforms/i,
  /facebook\.com\/tr|connect\.facebook\.net/i,
  /clarity\.ms/i,
  /mixpanel\.com/i,
  /amplitude\.com/i,
  /datadoghq\.com|browser-intake-datadog/i,
  /recaptcha|hcaptcha|turnstile/i,
  /bugsnag\.com/i,
  /fullstory\.com/i,
  /logrocket\.(?:com|io)/i,
  /newrelic\.com|nr-data\.net/i,
  /optimizely\.com/i,
  /launchdarkly\.com/i,
  /posthog\.com/i,
  /plausible\.io/i,
  /linkedin\.com\/px|px\.ads\.linkedin\.com/i,
  /bat\.bing\.com/i,
  /\/(?:collect|telemetry|metrics|beacon|track|events|log)(?:[/?#]|$)/i,
];

export const SUBMIT_CONFIRMATION_RE =
  /thank you|thanks for applying|application (?:has been )?(?:received|submitted|complete)|we(?:'ve| have) received your application|successfully submitted|confirmation/i;

export const SUBMIT_URL_CONFIRMATION_RE = /confirm|thank|success|submitted|complete/i;

export const SUBMIT_VALIDATION_ERROR_RE =
  /required|invalid|please (?:enter|select|provide|fix|complete)|must be/i;

export function isTelemetryOrAnalyticsUrl(url: string): boolean {
  if (!url) return false;
  return TELEMETRY_URL_PATTERNS.some((re) => re.test(url));
}

export function isLikelySubmitResponse(method: string, status: number, url: string): boolean {
  const m = method.toUpperCase();
  if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH') return false;
  if (status < 200 || status >= 300) return false;
  return !isTelemetryOrAnalyticsUrl(url);
}

export interface SubmitEvaluationInput {
  preSubmitUrl: string;
  currentUrl: string;
  bodyText: string;
  invalidCount: number;
  alertTexts: string[];
  observedSubmitPostOk: boolean;
  submitStillPresent: boolean;
  postChallenge?: string | null;
}

export interface SubmitEvaluationResult {
  status: 'success' | 'needs_human';
  confirmed: boolean;
  hasValidationError: boolean;
  reason: string;
}

export function evaluateSubmitOutcome(input: SubmitEvaluationInput): SubmitEvaluationResult {
  if (input.postChallenge) {
    return {
      status: 'needs_human',
      confirmed: false,
      hasValidationError: false,
      reason: `Automation stopped after submit: ${input.postChallenge} detected.`,
    };
  }

  const urlChanged = input.currentUrl !== input.preSubmitUrl;
  const hasTextOrUrlConfirmation =
    SUBMIT_CONFIRMATION_RE.test(input.bodyText) ||
    (urlChanged && SUBMIT_URL_CONFIRMATION_RE.test(input.currentUrl));

  const hasValidationError =
    input.invalidCount > 0 ||
    input.alertTexts.some((text) => SUBMIT_VALIDATION_ERROR_RE.test(text));

  if (hasValidationError && !hasTextOrUrlConfirmation) {
    const reason =
      input.alertTexts[0] ||
      `${input.invalidCount} required or invalid field(s) blocked submission.`;
    return {
      status: 'needs_human',
      confirmed: false,
      hasValidationError: true,
      reason,
    };
  }

  const confirmed =
    hasTextOrUrlConfirmation ||
    input.observedSubmitPostOk ||
    (!input.submitStillPresent && urlChanged);

  if (confirmed) {
    return {
      status: 'success',
      confirmed: true,
      hasValidationError: false,
      reason: 'Submission confirmed.',
    };
  }

  return {
    status: 'needs_human',
    confirmed: false,
    hasValidationError: false,
    reason: input.submitStillPresent
      ? 'Clicked Submit, but could not verify a confirmation message and the Submit button is still visible.'
      : 'Clicked Submit, but could not verify a confirmation message on the page.',
  };
}
