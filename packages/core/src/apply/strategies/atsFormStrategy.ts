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
  extractVisibleFormFields,
  fillDiscoveredFields,
  hasButtonMatching,
  withPersistentApplyPage,
} from '../playwrightRunner';
import type { ApplyStrategy, ApplyStrategyContext } from '../types';

const ATS_SOURCES = new Set<ApplySourceKey>(['greenhouse', 'lever', 'ashby', 'workable']);

const SUBMIT_PATTERNS = [
  /\bsubmit\s+application\b/i,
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
      url.includes('workable.com')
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

      // Some Ashby/Workable pages show the JD first with an "Apply for this job" tab/button
      let fields = await extractVisibleFormFields(page);
      if (fields.length === 0) {
        const opened = await clickButtonMatching(page, [/\bapply\s+for\s+this\s+job\b/i, /\bapply\s+now\b/i]);
        if (opened) {
          fields = await extractVisibleFormFields(page);
        }
      }

      if (fields.length === 0) {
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

      const outcome = await fillDiscoveredFields({
        page,
        ctx,
        fields,
        filledFields,
        answeredQuestions,
      });

      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: 2,
        label: 'ats-filled',
        screenshots,
      });

      if (outcome.pendingQuestion) {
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

      const submitBtn = await hasButtonMatching(page, SUBMIT_PATTERNS);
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

      await clickButtonMatching(page, SUBMIT_PATTERNS);
      await page.waitForTimeout(250);
      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: 3,
        label: 'ats-submitted',
        screenshots,
      });

      return {
        status: 'success',
        strategyId: this.id,
        message: `ATS application submitted (${Object.keys(filledFields).length} field(s), resume & cover letter handled).`,
        screenshots,
        answeredQuestions,
        filledFields,
      };
    });
  }
}
