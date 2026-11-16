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
  extractVisibleFormFields,
  fillDiscoveredFields,
  withPersistentApplyPage,
} from '../playwrightRunner';
import type { ApplyStrategy, ApplyStrategyContext } from '../types';

export class FallbackBrowserStrategy implements ApplyStrategy {
  readonly id = 'fallback_assisted';
  readonly name = 'Fallback Assisted Apply (Playwright Persistent Profile)';

  canHandle(_job: NormalizedJobRecord, _sourceKey: ApplySourceKey): boolean {
    return true;
  }

  async apply(ctx: ApplyStrategyContext): Promise<ApplyStrategyResult> {
    const screenshots: ApplyStepScreenshot[] = [];
    const answeredQuestions: ApplyAnsweredItem[] = [];
    const filledFields: Record<string, string> = {};
    const targetUrl = ctx.job.applyUrl || ctx.job.canonicalUrl;
    const settings = ctx.deps.settingsStore.getSettings();

    if (!targetUrl.startsWith('http')) {
      return {
        status: 'needs_human',
        strategyId: this.id,
        message: 'No external HTTP URL available; complete manually and confirm.',
        screenshots,
        answeredQuestions,
        filledFields,
        requiresFinalReview: true,
        humanPrompt: 'Open the job source manually, submit using your approved PDF, and confirm.',
        pendingQuestion: {
          id: '__confirm_submit__',
          question: `Mark ${ctx.job.title} at ${ctx.job.company} as manually submitted?`,
          fieldType: 'confirm_submit',
          reason: 'Fallback assisted apply leaves final submit to you.',
        },
      };
    }

    return withPersistentApplyPage(settings.playwrightProfileDir, async (page) => {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: 1,
        label: 'fallback-opened',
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
          humanPrompt: `Detected ${challenge} on fallback page. Complete verification manually.`,
        };
      }

      const fields = await extractVisibleFormFields(page);
      if (fields.length > 0) {
        await fillDiscoveredFields({
          page,
          ctx,
          fields,
          filledFields,
          answeredQuestions,
          allowOptionalUnknown: true,
        });

        await captureApplyScreenshot({
          page,
          screenshotsDir: ctx.screenshotsDir,
          queueItemId: ctx.queueItemId,
          step: 2,
          label: 'fallback-prefilled',
          screenshots,
        });
      }

      if (ctx.dryRun) {
        return {
          status: 'success',
          strategyId: this.id,
          message: `Dry-run assisted preparation finished (${Object.keys(filledFields).length} field(s) pre-filled; final submit left for human).`,
          screenshots,
          answeredQuestions,
          filledFields,
        };
      }

      if (ctx.approvedFinalSubmit) {
        return {
          status: 'success',
          strategyId: this.id,
          message: `User confirmed manual completion after pre-filling ${Object.keys(filledFields).length} field(s).`,
          screenshots,
          answeredQuestions,
          filledFields,
        };
      }

      return {
        status: 'needs_human',
        strategyId: this.id,
        message: `Fallback assisted apply pre-filled ${Object.keys(filledFields).length} field(s) and saved screenshots. Final submission left to user.`,
        screenshots,
        answeredQuestions,
        filledFields,
        requiresFinalReview: true,
        humanPrompt: `Opened ${targetUrl} and pre-filled ${Object.keys(filledFields).length} field(s). Finish final submit in your browser and click Confirm Submitted.`,
        pendingQuestion: {
          id: '__confirm_submit__',
          question: `Confirm submission for ${ctx.job.title} at ${ctx.job.company}?`,
          fieldType: 'confirm_submit',
          reason: 'Fallback strategy always leaves final submit to the user.',
        },
      };
    });
  }
}
