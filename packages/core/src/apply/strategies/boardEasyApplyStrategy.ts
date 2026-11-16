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

const SUPPORTED_BOARDS = new Set<ApplySourceKey>([
  'linkedin',
  'naukri',
  'foundit',
  'instahyre',
  'wellfound',
]);

const EASY_APPLY_TRIGGER_PATTERNS = [
  /\beasy\s*apply\b/i,
  /\bquick\s*apply\b/i,
  /\bapply\s*now\b/i,
  /\bapply\b/i,
];

const NEXT_STEP_PATTERNS = [/\bnext\b/i, /\bcontinue\b/i, /\breview\b/i, /\bproceed\b/i];

const FINAL_SUBMIT_PATTERNS = [
  /\bsubmit\s+application\b/i,
  /\bsubmit\b/i,
  /\bsend\s+application\b/i,
  /\bcomplete\s+application\b/i,
];

export class BoardEasyApplyStrategy implements ApplyStrategy {
  readonly id = 'board_easy_apply';
  readonly name = 'Job Board Easy / Modal Apply';

  canHandle(_job: NormalizedJobRecord, sourceKey: ApplySourceKey): boolean {
    return SUPPORTED_BOARDS.has(sourceKey);
  }

  async apply(ctx: ApplyStrategyContext): Promise<ApplyStrategyResult> {
    const screenshots: ApplyStepScreenshot[] = [];
    const answeredQuestions: ApplyAnsweredItem[] = [];
    const filledFields: Record<string, string> = {};
    const targetUrl = ctx.job.applyUrl || ctx.job.canonicalUrl;
    const settings = ctx.deps.settingsStore.getSettings();

    if (!targetUrl.startsWith('http')) {
      return {
        status: 'failed',
        strategyId: this.id,
        message: `Invalid application URL for Easy Apply: ${targetUrl}`,
        screenshots,
        answeredQuestions,
        filledFields,
      };
    }

    return withPersistentApplyPage(settings.playwrightProfileDir, async (page) => {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      await captureApplyScreenshot({
        page,
        screenshotsDir: ctx.screenshotsDir,
        queueItemId: ctx.queueItemId,
        step: 1,
        label: 'landing-page',
        screenshots,
      });

      const landingChallenge = await checkPageForChallenge(page);
      if (landingChallenge) {
        return {
          status: 'needs_human',
          strategyId: this.id,
          message: `Automation stopped immediately: ${landingChallenge} detected.`,
          screenshots,
          answeredQuestions,
          filledFields,
          challengeDetected: landingChallenge,
          humanPrompt: `Detected ${landingChallenge} on ${ctx.job.company}. Please solve verification in your browser session and resume.`,
        };
      }

      // Click Easy Apply / Apply button if modal isn't open yet
      const fieldsBefore = await extractVisibleFormFields(page);
      if (fieldsBefore.length === 0) {
        const trigger = await clickButtonMatching(page, EASY_APPLY_TRIGGER_PATTERNS);
        if (trigger) {
          await captureApplyScreenshot({
            page,
            screenshotsDir: ctx.screenshotsDir,
            queueItemId: ctx.queueItemId,
            step: 2,
            label: 'opened-modal',
            screenshots,
          });
        }
      }

      // Multi-step modal loop (up to 6 wizard pages)
      for (let stepIdx = 1; stepIdx <= 6; stepIdx++) {
        const challenge = await checkPageForChallenge(page);
        if (challenge) {
          return {
            status: 'needs_human',
            strategyId: this.id,
            message: `Automation stopped immediately: ${challenge} detected on modal step ${stepIdx}.`,
            screenshots,
            answeredQuestions,
            filledFields,
            challengeDetected: challenge,
            humanPrompt: `Detected ${challenge} on step ${stepIdx}. Manual verification required before proceeding.`,
          };
        }

        const fields = await extractVisibleFormFields(page);
        if (fields.length > 0) {
          const fillOutcome = await fillDiscoveredFields({
            page,
            ctx,
            fields,
            filledFields,
            answeredQuestions,
          });

          if (fillOutcome.pendingQuestion) {
            await captureApplyScreenshot({
              page,
              screenshotsDir: ctx.screenshotsDir,
              queueItemId: ctx.queueItemId,
              step: screenshots.length + 1,
              label: `question-step-${stepIdx}`,
              screenshots,
            });
            return {
              status: 'needs_human',
              strategyId: this.id,
              message: `Paused on screening question: "${fillOutcome.pendingQuestion.question}"`,
              screenshots,
              answeredQuestions,
              filledFields,
              pendingQuestion: fillOutcome.pendingQuestion,
              humanPrompt: fillOutcome.pendingQuestion.reason,
            };
          }
        }

        await captureApplyScreenshot({
          page,
          screenshotsDir: ctx.screenshotsDir,
          queueItemId: ctx.queueItemId,
          step: screenshots.length + 1,
          label: `filled-step-${stepIdx}`,
          screenshots,
        });

        // Check if we have reached a final Submit button vs another Next button
        const finalBtn = await hasButtonMatching(page, FINAL_SUBMIT_PATTERNS);
        const nextBtn = await hasButtonMatching(page, NEXT_STEP_PATTERNS);

        if (nextBtn && !finalBtn) {
          await clickButtonMatching(page, NEXT_STEP_PATTERNS);
          continue;
        }

        if (finalBtn) {
          if (ctx.dryRun) {
            return {
              status: 'success',
              strategyId: this.id,
              message: `Dry-run complete: filled ${Object.keys(filledFields).length} field(s) across ${stepIdx} Easy Apply step(s); stopped before "${finalBtn}".`,
              screenshots,
              answeredQuestions,
              filledFields,
            };
          }

          if (ctx.mode === 'manual') {
            return {
              status: 'needs_human',
              strategyId: this.id,
              message: `Manual mode: form prepared with ${Object.keys(filledFields).length} field(s). Please complete submission and confirm.`,
              screenshots,
              answeredQuestions,
              filledFields,
              requiresFinalReview: true,
              humanPrompt: `Manual mode active for ${ctx.sourceKey}. Review the prepared fields and confirm once you submit.`,
              pendingQuestion: {
                id: '__confirm_submit__',
                question: `Confirm manual submission for ${ctx.job.title} at ${ctx.job.company}?`,
                fieldType: 'confirm_submit',
                reason: 'Manual mode leaves final submit to you.',
              },
            };
          }

          if (ctx.mode === 'review_first' && !ctx.approvedFinalSubmit) {
            return {
              status: 'needs_human',
              strategyId: this.id,
              message: `Ready for final confirmation before clicking "${finalBtn}" (${Object.keys(filledFields).length} field(s) filled).`,
              screenshots,
              answeredQuestions,
              filledFields,
              requiresFinalReview: true,
              humanPrompt: `Review-first mode paused before final submit ("${finalBtn}"). Approve to submit or inspect step screenshots.`,
              pendingQuestion: {
                id: '__confirm_submit__',
                question: `Approve final "${finalBtn}" for ${ctx.job.title} at ${ctx.job.company}?`,
                fieldType: 'confirm_submit',
                reason: 'Review-first mode requires confirmation prior to clicking Submit.',
              },
            };
          }

          // Auto mode or explicitly approved in review_first
          await clickButtonMatching(page, FINAL_SUBMIT_PATTERNS);
          await page.waitForTimeout(250);
          await captureApplyScreenshot({
            page,
            screenshotsDir: ctx.screenshotsDir,
            queueItemId: ctx.queueItemId,
            step: screenshots.length + 1,
            label: 'submitted',
            screenshots,
          });

          return {
            status: 'success',
            strategyId: this.id,
            message: `Easy Apply submitted "${finalBtn}" with ${Object.keys(filledFields).length} filled field(s).`,
            screenshots,
            answeredQuestions,
            filledFields,
          };
        }

        if (nextBtn) {
          await clickButtonMatching(page, NEXT_STEP_PATTERNS);
          continue;
        }
        break;
      }

      return {
        status: 'needs_human',
        strategyId: this.id,
        message: 'Could not locate final Submit button automatically; handing off for human completion.',
        screenshots,
        answeredQuestions,
        filledFields,
        requiresFinalReview: true,
        humanPrompt: 'Form fields were prepared, but the final Submit control was not unambiguously detected.',
      };
    });
  }
}
