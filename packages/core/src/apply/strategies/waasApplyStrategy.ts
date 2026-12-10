import fs from 'fs';
import path from 'path';
import type { Page } from 'playwright';
import { launchPersistentBrowserContext } from '@autoapply/connectors';
import { browserPreviewRegistry } from '../../admin/browserPreviewRegistry';
import type { StructuredLogger } from '../../logger';
import { detectChallengeOrCaptcha } from '../safetyRails';
import { truncateAtSentenceBoundary } from '../../outreach/sequenceComposer';

export const WAAS_SELECTORS = {
  applyTriggerButtons: [
    'button:has-text("Apply")',
    'a:has-text("Apply")',
    '[data-testid="waas-apply-button"]',
  ],
  noteTextarea: [
    'textarea[name*="note" i]',
    'textarea[name*="message" i]',
    'textarea[placeholder*="founder" i]',
    'textarea[placeholder*="note" i]',
    'textarea[data-testid="application-note"]',
    'textarea',
  ],
  submitButtons: [
    'button[type="submit"]',
    'button:has-text("Send application")',
    'button:has-text("Submit application")',
    'button:has-text("Submit")',
    'button:has-text("Send")',
  ],
  alreadyAppliedRe: /\b(already applied|application submitted|you applied|applied on|thank you for applying)\b/i,
  loginWallRe: /\b(sign in|log in|create an account|continue with y combinator|forgot password)\b/i,
} as const;

export interface WaasApplyStepParams {
  jobUrl: string;
  company: string;
  roleTitle: string;
  noteText: string;
  defaultMaxChars?: number;
  profileDir: string;
  screenshotsDir: string;
  touchId: number;
  mode: 'assisted' | 'autonomous';
  submitNow?: boolean;
  headless?: boolean;
  logger?: StructuredLogger;
}

export interface WaasApplyStepResult {
  status: 'sent' | 'awaiting_approval' | 'skipped' | 'needs_human' | 'failed';
  effectiveMaxChars: number;
  noteUsed: string;
  screenshotPath: string | null;
  reason?: string;
  message: string;
}

async function saveWaasScreenshot(
  page: Page,
  screenshotsDir: string,
  touchId: number,
  label: string,
  company: string,
  roleTitle: string
): Promise<string> {
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const safeLabel = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const filePath = path.join(screenshotsDir, `waas-touch-${touchId}-${safeLabel}-${Date.now()}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  browserPreviewRegistry.recordScreenshotFile({
    imagePath: filePath,
    queueItemId: null,
    step: touchId,
    label: `WaaS: ${label}`,
    url: page.url(),
    timestamp: new Date().toISOString(),
    jobTitle: roleTitle,
    company,
    source: 'live_agent',
  });
  return filePath;
}

async function findVisibleTextarea(page: Page): Promise<{ selector: string; maxLength: number } | null> {
  for (const sel of WAAS_SELECTORS.noteTextarea) {
    const loc = page.locator(sel).first();
    const count = await loc.count();
    if (count === 0) continue;
    const isVisible = await loc.isVisible().catch(() => false);
    if (!isVisible) continue;
    const maxLength = await loc
      .evaluate((el) => {
        const attr = el.getAttribute('maxlength') || el.getAttribute('data-max-length');
        const parsed = attr ? Number.parseInt(attr, 10) : NaN;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
      })
      .catch(() => 0);
    return { selector: sel, maxLength };
  }
  return null;
}

export async function runWaasApplyStep(params: WaasApplyStepParams): Promise<WaasApplyStepResult> {
  const defaultMax = params.defaultMaxChars ?? 500;
  const waasProfileDir = path.join(params.profileDir || './data/playwright-profile', 'workatastartup');
  const context = await launchPersistentBrowserContext(waasProfileDir, {
    headless: params.headless ?? true,
    viewport: { width: 1280, height: 860 },
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(12_000);

    await page.goto(params.jobUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(400);

    const currentUrl = page.url();
    const bodyText = await page.evaluate(() => document.body?.innerText ?? '');

    // 1. Detect CAPTCHA / security challenge
    const challenge = detectChallengeOrCaptcha(bodyText);
    if (challenge) {
      const shot = await saveWaasScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'challenge',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        effectiveMaxChars: defaultMax,
        noteUsed: params.noteText,
        screenshotPath: shot,
        reason: 'challenge_detected',
        message: `Work at a Startup showed a security check (${challenge}). Complete it manually in the browser.`,
      };
    }

    // 2. Detect login wall / expired YC session
    const hasLoginForm =
      /\/(users\/sign_in|login|sign_in)/i.test(currentUrl) ||
      (WAAS_SELECTORS.loginWallRe.test(bodyText) &&
        (await page.locator('input[type="password"]').count()) > 0);
    if (hasLoginForm) {
      const shot = await saveWaasScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'login-required',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        effectiveMaxChars: defaultMax,
        noteUsed: params.noteText,
        screenshotPath: shot,
        reason: 'waas_login_expired',
        message:
          'Work at a Startup session is not signed in. Connect "Work at a Startup (YC)" in Settings -> Platforms and resume.',
      };
    }

    // 3. Detect already applied
    if (WAAS_SELECTORS.alreadyAppliedRe.test(bodyText)) {
      const shot = await saveWaasScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'already-applied',
        params.company,
        params.roleTitle
      );
      return {
        status: 'skipped',
        effectiveMaxChars: defaultMax,
        noteUsed: '',
        screenshotPath: shot,
        reason: 'already_applied',
        message: 'Already applied to this Work at a Startup role.',
      };
    }

    // 4. Open application modal/form if note textarea is not yet visible
    let field = await findVisibleTextarea(page);
    if (!field) {
      for (const triggerSel of WAAS_SELECTORS.applyTriggerButtons) {
        const btn = page.locator(triggerSel).first();
        if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
          await btn.click({ timeout: 5000 });
          await page.waitForTimeout(350);
          field = await findVisibleTextarea(page);
          if (field) break;
        }
      }
    }

    if (!field) {
      const shot = await saveWaasScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'unexpected-page',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        effectiveMaxChars: defaultMax,
        noteUsed: params.noteText,
        screenshotPath: shot,
        reason: 'note_field_not_found',
        message:
          'Could not find the Work at a Startup founder note field on this page. Please review and apply manually.',
      };
    }

    // 5. Enforce runtime DOM maxlength (never exceed the site's real limit)
    const effectiveMaxChars = field.maxLength > 0 ? Math.min(defaultMax, field.maxLength) : defaultMax;
    const noteUsed = truncateAtSentenceBoundary(params.noteText, effectiveMaxChars);

    const textarea = page.locator(field.selector).first();
    await textarea.fill(noteUsed, { timeout: 5000 });

    const actualValue = await textarea.inputValue();
    if (!actualValue.trim()) {
      const shot = await saveWaasScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'fill-failed',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        effectiveMaxChars,
        noteUsed,
        screenshotPath: shot,
        reason: 'note_fill_unverified',
        message: 'Filled founder note did not stick in the textarea. Please complete manually.',
      };
    }

    const preSubmitShot = await saveWaasScreenshot(
      page,
      params.screenshotsDir,
      params.touchId,
      'prepared',
      params.company,
      params.roleTitle
    );

    // 6. Assisted mode stops strictly BEFORE clicking final Submit
    const shouldSubmit = params.mode === 'autonomous' || params.submitNow === true;
    if (!shouldSubmit) {
      return {
        status: 'awaiting_approval',
        effectiveMaxChars,
        noteUsed,
        screenshotPath: preSubmitShot,
        message:
          'Work at a Startup note prepared and verified in preview. Approve to submit the application.',
      };
    }

    // 7. Submit and verify applied confirmation
    let submitted = false;
    for (const submitSel of WAAS_SELECTORS.submitButtons) {
      const btn = page.locator(submitSel).first();
      if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click({ timeout: 5000 });
        submitted = true;
        break;
      }
    }

    if (!submitted) {
      return {
        status: 'needs_human',
        effectiveMaxChars,
        noteUsed,
        screenshotPath: preSubmitShot,
        reason: 'submit_button_not_found',
        message: 'Could not locate the final Submit button on Work at a Startup. Please submit manually.',
      };
    }

    await page.waitForTimeout(600);
    const postText = await page.evaluate(() => document.body?.innerText ?? '');
    const postShot = await saveWaasScreenshot(
      page,
      params.screenshotsDir,
      params.touchId,
      'submitted',
      params.company,
      params.roleTitle
    );

    if (WAAS_SELECTORS.alreadyAppliedRe.test(postText)) {
      return {
        status: 'sent',
        effectiveMaxChars,
        noteUsed,
        screenshotPath: postShot,
        message: 'Submitted Work at a Startup application and verified confirmation.',
      };
    }

    return {
      status: 'needs_human',
      effectiveMaxChars,
      noteUsed,
      screenshotPath: postShot,
      reason: 'submit_unconfirmed',
      message:
        'Clicked Submit on Work at a Startup, but could not confirm the "Applied" state. Please verify in the browser.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    params.logger?.warn('waas-apply', 'WaaS apply step failed', {
      jobUrl: params.jobUrl,
      error: msg,
    });
    return {
      status: 'failed',
      effectiveMaxChars: defaultMax,
      noteUsed: params.noteText,
      screenshotPath: null,
      reason: 'waas_error',
      message: `Work at a Startup step failed: ${msg}`,
    };
  } finally {
    await context.close();
  }
}
