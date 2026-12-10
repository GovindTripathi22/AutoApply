import fs from 'fs';
import path from 'path';
import type { Page } from 'playwright';
import { launchPersistentBrowserContext } from '@autoapply/connectors';
import { browserPreviewRegistry } from '../admin/browserPreviewRegistry';
import type { StructuredLogger } from '../logger';
import { detectChallengeOrCaptcha } from '../apply/safetyRails';
import { truncateAtSentenceBoundary } from './sequenceComposer';

export const LINKEDIN_SELECTORS = {
  connectButton: [
    'main button:has-text("Connect")',
    'button[aria-label*="Invite"][aria-label*="connect" i]',
    'button:has-text("Connect")',
  ],
  moreActionsButton: [
    'main button[aria-label*="More actions" i]',
    'main button:has-text("More")',
    'button:has-text("More")',
  ],
  moreConnectMenuItem: [
    '[role="menuitem"]:has-text("Connect")',
    '.artdeco-dropdown__item:has-text("Connect")',
    'div[role="button"]:has-text("Connect")',
  ],
  addNoteButton: [
    'button[aria-label="Add a note"]',
    'button:has-text("Add a note")',
  ],
  noteTextarea: [
    'textarea[name="message"]',
    'textarea#custom-message',
    '[role="dialog"] textarea',
  ],
  sendButton: [
    'button[aria-label="Send invitation"]',
    'button[aria-label="Send now"]',
    '[role="dialog"] button:has-text("Send")',
    'button:has-text("Send without a note")',
  ],
  sendWithoutNoteButton: [
    'button[aria-label="Send without a note"]',
    'button:has-text("Send without a note")',
  ],
  pendingButton: [
    'main button:has-text("Pending")',
    'button[aria-label*="Pending" i]',
  ],
  followButton: [
    'main button:has-text("Follow")',
  ],
  messageButton: [
    'main button:has-text("Message")',
  ],
  weeklyLimitRe: /weekly invitation limit|reached the weekly invitation limit|temporarily restricted/i,
  monthlyNoteQuotaRe: /monthly limit of personalized invitations|personalized invitations?.*limit|upgrade to premium/i,
  checkpointRe: /security verification|verify your identity|let's do a quick security check|unusual activity/i,
  loginWallRe: /sign in|join linkedin|welcome back|forgot password/i,
} as const;

export interface LinkedInInviteStepParams {
  profileUrl: string;
  company: string;
  roleTitle: string;
  noteText: string;
  linkedinPremium: boolean;
  /** HARD SAFETY GUARD: When false (default), NO code path clicks Send on LinkedIn. */
  linkedinAutoSend: boolean;
  linkedinSendWithoutNote: boolean;
  /** Only honored when linkedinAutoSend is ALSO true. */
  submitNow?: boolean;
  profileDir: string;
  screenshotsDir: string;
  touchId: number;
  headless?: boolean;
  logger?: StructuredLogger;
}

export interface LinkedInInviteStepResult {
  status: 'sent' | 'awaiting_approval' | 'skipped' | 'needs_human' | 'failed';
  noteUsed: string;
  maxChars: number;
  screenshotPath: string | null;
  reason?: string;
  pauseLinkedinDays?: number;
  sentWithoutNote?: boolean;
  message: string;
}

async function saveLinkedInScreenshot(
  page: Page,
  screenshotsDir: string,
  touchId: number,
  label: string,
  company: string,
  roleTitle: string
): Promise<string> {
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const safeLabel = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const filePath = path.join(screenshotsDir, `linkedin-touch-${touchId}-${safeLabel}-${Date.now()}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  browserPreviewRegistry.recordScreenshotFile({
    imagePath: filePath,
    queueItemId: null,
    step: touchId,
    label: `LinkedIn: ${label}`,
    url: page.url(),
    timestamp: new Date().toISOString(),
    jobTitle: roleTitle,
    company,
    source: 'live_agent',
  });
  return filePath;
}

async function firstVisible(page: Page, selectors: readonly string[]) {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
      return loc;
    }
  }
  return null;
}

export async function runLinkedInInviteStep(
  params: LinkedInInviteStepParams
): Promise<LinkedInInviteStepResult> {
  const maxChars = params.linkedinPremium ? 300 : 200;
  const noteUsed = truncateAtSentenceBoundary(params.noteText, maxChars);
  const liProfileDir = path.join(params.profileDir || './data/playwright-profile', 'linkedin');

  const context = await launchPersistentBrowserContext(liProfileDir, {
    headless: params.headless ?? false,
    viewport: { width: 1280, height: 860 },
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(12_000);

    await page.goto(params.profileUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(450);

    const currentUrl = page.url();
    const bodyText = await page.evaluate(() => document.body?.innerText ?? '');

    // 1. Checkpoint / CAPTCHA -> stop immediately and pause LinkedIn for 7 days
    const challenge = detectChallengeOrCaptcha(bodyText);
    if (
      challenge ||
      /\/checkpoint\//i.test(currentUrl) ||
      LINKEDIN_SELECTORS.checkpointRe.test(bodyText)
    ) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'checkpoint',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: 'linkedin_checkpoint',
        pauseLinkedinDays: 7,
        message:
          'LinkedIn displayed a security checkpoint or CAPTCHA. Automated LinkedIn actions paused for 7 days.',
      };
    }

    // 2. Login wall -> stop & ask user to sign in
    if (
      /\/(login|uas\/login|authwall)/i.test(currentUrl) ||
      (LINKEDIN_SELECTORS.loginWallRe.test(bodyText) &&
        (await page.locator('input[type="password"]').count()) > 0)
    ) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'login-required',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: 'linkedin_login_expired',
        message:
          'LinkedIn session is signed out. Connect LinkedIn in Settings -> Platforms and resume.',
      };
    }

    // 3. Weekly invitation limit banner -> pause LinkedIn for 7 days
    if (LINKEDIN_SELECTORS.weeklyLimitRe.test(bodyText)) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'weekly-limit',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: 'linkedin_weekly_limit',
        pauseLinkedinDays: 7,
        message:
          'LinkedIn weekly invitation limit reached. Pausing LinkedIn invites for 7 days.',
      };
    }

    // 4. Already pending?
    if (await firstVisible(page, LINKEDIN_SELECTORS.pendingButton)) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'already-pending',
        params.company,
        params.roleTitle
      );
      return {
        status: 'skipped',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: 'already_pending',
        message: 'LinkedIn invitation is already pending for this founder.',
      };
    }

    // 5. Locate Connect button directly or under More
    let connectBtn = await firstVisible(page, LINKEDIN_SELECTORS.connectButton);
    if (!connectBtn) {
      const moreBtn = await firstVisible(page, LINKEDIN_SELECTORS.moreActionsButton);
      if (moreBtn) {
        await moreBtn.click({ timeout: 4000 });
        await page.waitForTimeout(300);
        connectBtn = await firstVisible(page, LINKEDIN_SELECTORS.moreConnectMenuItem);
      }
    }

    if (!connectBtn) {
      const isFirstDegree = /\b1st\b/.test(bodyText) && Boolean(await firstVisible(page, LINKEDIN_SELECTORS.messageButton));
      const isFollowOnly = Boolean(await firstVisible(page, LINKEDIN_SELECTORS.followButton));
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        isFirstDegree ? 'already-connected' : 'no-connect',
        params.company,
        params.roleTitle
      );
      return {
        status: 'skipped',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: isFirstDegree ? 'already_connected' : isFollowOnly ? 'follow_only' : 'connect_unavailable',
        message: isFirstDegree
          ? 'Already connected (1st degree) on LinkedIn.'
          : isFollowOnly
            ? 'Founder profile is Follow-only (no Connect option available).'
            : 'Connect button was not available on this LinkedIn profile.',
      };
    }

    // Click Connect to open invitation modal
    await connectBtn.click({ timeout: 5000 });
    await page.waitForTimeout(400);

    // Check if weekly limit banner appeared after clicking Connect
    const modalBody = await page.evaluate(() => document.body?.innerText ?? '');
    if (LINKEDIN_SELECTORS.weeklyLimitRe.test(modalBody)) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'weekly-limit-modal',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        noteUsed,
        maxChars,
        screenshotPath: shot,
        reason: 'linkedin_weekly_limit',
        pauseLinkedinDays: 7,
        message: 'LinkedIn weekly invitation limit reached. Pausing LinkedIn invites for 7 days.',
      };
    }

    // Check monthly personalized note quota on free accounts
    let noteQuotaHit = LINKEDIN_SELECTORS.monthlyNoteQuotaRe.test(modalBody);
    const addNoteBtn = await firstVisible(page, LINKEDIN_SELECTORS.addNoteButton);
    if (addNoteBtn && !noteQuotaHit) {
      await addNoteBtn.click({ timeout: 4000 });
      await page.waitForTimeout(300);
    }

    const afterAddNoteText = await page.evaluate(() => document.body?.innerText ?? '');
    if (LINKEDIN_SELECTORS.monthlyNoteQuotaRe.test(afterAddNoteText)) {
      noteQuotaHit = true;
    }

    const textarea = await firstVisible(page, LINKEDIN_SELECTORS.noteTextarea);
    let finalNote = noteUsed;
    if (textarea && !noteQuotaHit) {
      // Respect runtime maxlength attribute if LinkedIn enforces a stricter cap
      const domMax = await textarea
        .evaluate((el) => {
          const v = Number.parseInt(el.getAttribute('maxlength') || '', 10);
          return Number.isFinite(v) && v > 0 ? v : 0;
        })
        .catch(() => 0);
      const effectiveMax = domMax > 0 ? Math.min(maxChars, domMax) : maxChars;
      finalNote = truncateAtSentenceBoundary(noteUsed, effectiveMax);
      await textarea.fill(finalNote, { timeout: 4000 });
    } else if (noteQuotaHit && !params.linkedinSendWithoutNote) {
      const shot = await saveLinkedInScreenshot(
        page,
        params.screenshotsDir,
        params.touchId,
        'note-quota-reached',
        params.company,
        params.roleTitle
      );
      return {
        status: 'needs_human',
        noteUsed: finalNote,
        maxChars,
        screenshotPath: shot,
        reason: 'linkedin_note_quota_reached',
        message:
          'LinkedIn free monthly limit for personalized notes reached. Enable "Allow send without note" in settings or send manually.',
      };
    }

    const preSendShot = await saveLinkedInScreenshot(
      page,
      params.screenshotsDir,
      params.touchId,
      'prepared-note',
      params.company,
      params.roleTitle
    );

    // HARD SAFETY INVARIANT:
    // When linkedinAutoSend is OFF (default), NEVER click Send under any circumstance.
    if (!params.linkedinAutoSend || !params.submitNow) {
      return {
        status: 'awaiting_approval',
        noteUsed: finalNote,
        maxChars,
        screenshotPath: preSendShot,
        message: params.linkedinAutoSend
          ? 'LinkedIn invitation prepared with note pre-filled. Approve to send.'
          : 'Assisted mode (LinkedIn Auto-Send is OFF): invitation prepared with note pre-filled. Click Send manually in LinkedIn, then confirm.',
      };
    }

    // Opt-in linkedinAutoSend === true AND submitNow === true
    const sendBtn = noteQuotaHit
      ? await firstVisible(page, LINKEDIN_SELECTORS.sendWithoutNoteButton)
      : await firstVisible(page, LINKEDIN_SELECTORS.sendButton);

    if (!sendBtn) {
      return {
        status: 'needs_human',
        noteUsed: finalNote,
        maxChars,
        screenshotPath: preSendShot,
        reason: 'send_button_not_found',
        message: 'Could not locate LinkedIn Send button. Please complete manually.',
      };
    }

    await sendBtn.click({ timeout: 5000 });
    await page.waitForTimeout(500);

    const postText = await page.evaluate(() => document.body?.innerText ?? '');
    const postShot = await saveLinkedInScreenshot(
      page,
      params.screenshotsDir,
      params.touchId,
      'sent',
      params.company,
      params.roleTitle
    );

    if (LINKEDIN_SELECTORS.weeklyLimitRe.test(postText)) {
      return {
        status: 'needs_human',
        noteUsed: finalNote,
        maxChars,
        screenshotPath: postShot,
        reason: 'linkedin_weekly_limit',
        pauseLinkedinDays: 7,
        message: 'LinkedIn reported weekly invitation limit on Send. Pausing LinkedIn for 7 days.',
      };
    }

    return {
      status: 'sent',
      noteUsed: noteQuotaHit ? '' : finalNote,
      maxChars,
      screenshotPath: postShot,
      sentWithoutNote: noteQuotaHit,
      message: noteQuotaHit
        ? 'LinkedIn invitation sent without note (note quota reached, opt-in enabled).'
        : 'LinkedIn connection invitation sent with verified note.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    params.logger?.warn('linkedin-invite', 'LinkedIn invite step failed', {
      profileUrl: params.profileUrl,
      error: msg,
    });
    return {
      status: 'failed',
      noteUsed,
      maxChars,
      screenshotPath: null,
      reason: 'linkedin_error',
      message: `LinkedIn invite step failed: ${msg}`,
    };
  } finally {
    await context.close();
  }
}
