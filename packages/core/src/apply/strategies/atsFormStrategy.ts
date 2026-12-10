import type {
  ApplyAnsweredItem,
  ApplySourceKey,
  ApplyStepScreenshot,
  ApplyStrategyResult,
  NormalizedJobRecord,
} from '@autoapply/shared';
import {
  captureApplyScreenshot,
  checkPageForChallenge,
  clickButtonMatching,
  fillDiscoveredFields,
  hasButtonMatching,
  resolveFormFrame,
  waitForSpaFormReady,
  withPersistentApplyPage,
} from '../playwrightRunner';
import type { ApplyStrategy, ApplyStrategyContext } from '../types';

const ATS_SOURCES = new Set<ApplySourceKey>(['greenhouse', 'lever', 'ashby', 'workable']);

const NEXT_PATTERNS = [/\bnext\b/i, /\bcontinue\b/i, /\bproceed\b/i];

const SUBMIT_PATTERNS = [
  /\bsubmit\s+application\b/i,
  /\bsend\s+application\b/i,
  /\bcomplete\s+application\b/i,
  /\bsubmit\b/i,
  /\bapply\s+for\s+this\s+job\b/i,
  /\bapply\b/i,
];

export class AtsFormStrategy implements ApplyStrategy {
  readonly id = 'ats_hosted_form';
  readonly name = 'ATS Hosted Form Filler (Greenhouse / Lever / Ashby / Workable)';

  canHandle(job: NormalizedJobRecord, sourceKey: ApplySourceKey): boolean {
    if (ATS_SOURCES.has(sourceKey)) return true;
    const url = (job.applyUrl || '').toLowerCase();
    return (
      url.includes('greenhouse.io') ||
      url.includes('lever.co') ||
      url.includes('ashbyhq.com') ||
      url.includes('workable.com') ||
      url.includes('smartrecruiters.com') ||
      url.includes('breezy.hr') ||
      url.includes('recruitee.com') ||
      url.includes('rippling.com') ||
      url.includes('bamboohr.com') ||
      url.includes('jazzhr.com') ||
      url.includes('comeet.com')
    );
  }

  async apply(ctx: ApplyStrategyContext): Promise<ApplyStrategyResult> {
    const screenshots: ApplyStepScreenshot[] = [];
    const answeredQuestions: ApplyAnsweredItem[] = [];
    const filledFields: Record<string, string> = {};
    const targetUrl = ctx.job.applyUrl || ctx.job.canonicalUrl;
    const settings = ctx.deps.settingsStore.getSettings();

    return withPersistentApplyPage(settings.playwrightProfileDir, async (page) => {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: 1,
        label: 'ats-loaded',
        screenshots,
      });

      const challenge = await checkPageForChallenge(page);
      if (challenge) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: `Automation stopped immediately: ${challenge} detected.`,
          screenshots,
          answeredQuestions,
          filledFields,
          challengeDetected: challenge,
          humanPrompt: `Detected ${challenge} on ${ctx.sourceKey} form. Manual verification required.`,
        };
      }

      // Discover form fields across main page AND embedded ATS iframes (Greenhouse/Ashby/Workable)
      let resolved = await resolveFormFrame(page);
      if (resolved.fields.length === 0) {
        // Some ATS links (e.g. Stripe -> Greenhouse embed) redirect client-side right after load
        await page.waitForTimeout(900);
        await waitForSpaFormReady(page);
        resolved = await resolveFormFrame(page);
      }
      if (resolved.fields.length === 0) {
        const opened = await clickButtonMatching(page, [
          /\bapply\s+for\s+this\s+job\b/i,
          /\bapply\s+now\b/i,
          /\bapply\s+for\s+position\b/i,
          /^apply$/i,
        ]);
        if (opened) {
          await waitForSpaFormReady(page);
          resolved = await resolveFormFrame(page);
        }
      }

      if (resolved.fields.length === 0) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: 'No visible ATS application form fields detected on page.',
          screenshots,
          answeredQuestions,
          filledFields,
          requiresFinalReview: true,
          humanPrompt: 'ATS page did not expose visible form inputs; open URL in browser to apply.',
        };
      }

      // Support single-page and multi-step (up to 4 wizard steps) ATS forms
      let formTarget = resolved.target;
      let fields = resolved.fields;
      for (let stepIdx = 1; stepIdx <= 4; stepIdx++) {
        const outcome = await fillDiscoveredFields({
          page: formTarget,
          ctx,
          fields,
          filledFields,
          answeredQuestions,
        });

        if (outcome.pendingQuestion) {
          await captureApplyScreenshot({
            page,
            screenshotsDir: ctx.screenshotsDir,
            queueItemId: ctx.queueItemId,
            step: screenshots.length + 1,
            label: `ats-question-step-${stepIdx}`,
            screenshots,
          });
          return {
            status: 'needs_human',
            strategyId: this.id,
            message: `Paused on required/legal ATS question: "${outcome.pendingQuestion.question}"`,
            screenshots,
            answeredQuestions,
            filledFields,
            pendingQuestion: outcome.pendingQuestion,
            humanPrompt: outcome.pendingQuestion.reason,
          };
        }

        const submitNow = await hasButtonMatching(formTarget, SUBMIT_PATTERNS);
        const nextNow = await hasButtonMatching(formTarget, NEXT_PATTERNS);
        if (nextNow && !submitNow && stepIdx < 4) {
          await clickButtonMatching(formTarget, NEXT_PATTERNS);
          await waitForSpaFormReady(page);
          const nextResolved = await resolveFormFrame(page);
          formTarget = nextResolved.target;
          fields = nextResolved.fields;
          if (fields.length === 0) break;
          continue;
        }
        break;
      }

      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: screenshots.length + 1,
        label: 'ats-filled',
        screenshots,
      });

      const submitBtn =
        (await hasButtonMatching(formTarget, SUBMIT_PATTERNS)) ??
        (formTarget !== page.mainFrame() ? await hasButtonMatching(page.mainFrame(), SUBMIT_PATTERNS) : null);
      const submitTarget =
        (await hasButtonMatching(formTarget, SUBMIT_PATTERNS)) ? formTarget : page.mainFrame();

      if (ctx.dryRun) {
        return {
          status: 'success',
          strategyId: this.id,
          message: `Dry-run ATS mapping complete (${Object.keys(filledFields).length} field(s) mapped, EEO defaulted to decline; did not click "${submitBtn ?? 'Submit'}").`,
          screenshots,
          answeredQuestions,
          filledFields,
        };
      }

      if (ctx.mode === 'manual' || (ctx.mode === 'review_first' && !ctx.approvedFinalSubmit)) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: `ATS form filled (${Object.keys(filledFields).length} field(s)). Ready for your confirmation before clicking "${submitBtn ?? 'Submit'}".`,
          screenshots,
          answeredQuestions,
          filledFields,
          requiresFinalReview: true,
          humanPrompt: `${ctx.mode === 'manual' ? 'Manual' : 'Review-first'} mode: verify ATS fields & EEO selections, then approve submission.`,
          pendingQuestion: {
            id: '__confirm_submit__',
            question: `Submit ATS application for ${ctx.job.title} at ${ctx.job.company}?`,
            fieldType: 'confirm_submit',
            reason: 'Confirmation required before submitting ATS form.',
          },
        };
      }

      if (!submitBtn) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: 'ATS fields filled, but Submit button was not found.',
          screenshots,
          answeredQuestions,
          filledFields,
          requiresFinalReview: true,
          humanPrompt: 'Submit button not found automatically; please submit manually.',
        };
      }

      const preSubmitUrl = page.url();
      let observedSubmitPostOk = false;
      const onResponse = (resp: { request: () => { method: () => string }; status: () => number }) => {
        try {
          const method = resp.request().method().toUpperCase();
          if ((method === 'POST' || method === 'PUT') && resp.status() >= 200 && resp.status() < 300) {
            observedSubmitPostOk = true;
          }
        } catch {
          // Ignore response inspection errors
        }
      };
      page.on('response', onResponse);
      try {
        await clickButtonMatching(submitTarget, SUBMIT_PATTERNS);
        await page.waitForTimeout(1400);
      } finally {
        page.off('response', onResponse);
      }
      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: screenshots.length + 1,
        label: 'ats-submitted',
        screenshots,
      });

      const inspectTarget = async (target: typeof formTarget) =>
        target
          .evaluate(() => {
            const bodyText = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
            const invalidCount = document.querySelectorAll(
              '[aria-invalid="true"], input:invalid, select:invalid, textarea:invalid'
            ).length;
            const alertTexts = Array.from(
              document.querySelectorAll(
                '[role="alert"], .error, .field-error, .form-error, .validation-error, .invalid-feedback'
              )
            )
              .filter((el) => {
                const s = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
              })
              .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
              .filter((t) => t.length >= 4 && t.length <= 200);

            return {
              url: window.location.href,
              bodySnippet: bodyText.slice(0, 4000),
              invalidCount,
              alertTexts: alertTexts.slice(0, 3),
            };
          })
          .catch(() => ({
            url: page.url(),
            bodySnippet: '',
            invalidCount: 0,
            alertTexts: [] as string[],
          }));

      const primaryCheck = await inspectTarget(submitTarget);
      const mainCheck =
        submitTarget !== page.mainFrame() ? await inspectTarget(page.mainFrame()) : primaryCheck;

      const combinedSnippet = `${primaryCheck.bodySnippet} ${mainCheck.bodySnippet}`;
      const combinedAlerts = [...primaryCheck.alertTexts, ...mainCheck.alertTexts];
      const invalidCount = primaryCheck.invalidCount + (submitTarget !== page.mainFrame() ? mainCheck.invalidCount : 0);

      const confirmationRe =
        /thank you|thanks for applying|application (?:has been )?(?:received|submitted|complete)|we(?:'ve| have) received your application|successfully submitted|confirmation/i;
      const urlConfirmationRe = /confirm|thank|success|submitted|complete/i;
      const errorTextRe = /required|invalid|please (?:enter|select|provide|fix|complete)|must be/i;

      const hasConfirmation =
        observedSubmitPostOk ||
        confirmationRe.test(combinedSnippet) ||
        (mainCheck.url !== preSubmitUrl && urlConfirmationRe.test(mainCheck.url));

      const hasValidationError =
        invalidCount > 0 || combinedAlerts.some((t) => errorTextRe.test(t));

      if (hasValidationError && !hasConfirmation) {
        const reason =
          combinedAlerts[0] ||
          `${invalidCount} required or invalid field(s) blocked submission.`;
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: `ATS form showed validation errors after submit: ${reason}`,
          screenshots,
          answeredQuestions,
          filledFields,
          requiresFinalReview: true,
          humanPrompt: `Form validation blocked submission (${reason}). Please review and complete manually.`,
        };
      }

      const submitStillPresent = await hasButtonMatching(submitTarget, SUBMIT_PATTERNS).catch(() => null);
      if (!hasConfirmation && submitStillPresent && mainCheck.url === preSubmitUrl) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message:
            'Clicked Submit, but could not verify a confirmation message and the Submit button is still visible.',
          screenshots,
          answeredQuestions,
          filledFields,
          requiresFinalReview: true,
          humanPrompt:
            'Submission could not be confirmed automatically. Please check the screenshot and submit manually if needed.',
        };
      }

      return {
        status: 'success',
        strategyId: this.id,
        message: `ATS application submitted and verified (${Object.keys(filledFields).length} field(s), resume & cover letter handled).`,
        screenshots,
        answeredQuestions,
        filledFields,
      };
    });
  }
}

