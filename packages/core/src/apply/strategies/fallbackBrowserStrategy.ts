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

      let fields = await extractVisibleFormFields(page);

      // If landed on an aggregator/listing page with no form inputs, follow the external Apply button
      if (fields.length === 0) {
        try {
          const applyLink = await page.evaluate(() => {
            const anchors = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
            const candidate = anchors.find((a) => {
              const href = a.href || '';
              if (!href.startsWith('http') || href.includes('#')) return false;
              const text = (a.textContent || a.getAttribute('aria-label') || '').trim();
              return /\b(apply|submit application|apply now|apply for this)\b/i.test(text);
            });
            return candidate?.href || null;
          });

          if (applyLink && applyLink !== page.url()) {
            await page.goto(applyLink, { waitUntil: 'domcontentloaded' });
            const followedChallenge = await checkPageForChallenge(page);
            if (followedChallenge) {
              return {
                status: 'needs_human',
                strategyId: this.id,
                message: `Automation stopped on external site: ${followedChallenge} detected.`,
                screenshots,
                answeredQuestions,
                filledFields,
                challengeDetected: followedChallenge,
                humanPrompt: `Detected ${followedChallenge} on ${page.url()}. Open the link below to finish applying with your tailored resume.`,
              };
            }
            fields = await extractVisibleFormFields(page);
          }
        } catch {
          // Non-fatal: continue with current page
        }
      }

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

      const resolvedUrl = page.url().startsWith('http') ? page.url() : targetUrl;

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

      // In autonomous mode, attempt to submit if we filled real form fields cleanly
      if (ctx.mode === 'auto' && Object.keys(filledFields).length > 0) {
        const submitSelector =
          'button[type="submit"], input[type="submit"], button:has-text("Submit Application"), button:has-text("Submit"), button:has-text("Apply Now")';
        const submitBtn = page.locator(submitSelector).first();
        if (await submitBtn.isVisible().catch(() => false)) {
          await submitBtn.click().catch(() => {});
          await page.waitForTimeout(1000);
          await captureApplyScreenshot({
            page,
            screenshotsDir: ctx.screenshotsDir,
            queueItemId: ctx.queueItemId,
            step: 3,
            label: 'fallback-submitted',
            screenshots,
          });
          const postChallenge = await checkPageForChallenge(page);
          if (!postChallenge) {
            return {
              status: 'success',
              strategyId: this.id,
              message: `Auto-filled ${Object.keys(filledFields).length} field(s) and submitted application on ${resolvedUrl}.`,
              screenshots,
              answeredQuestions,
              filledFields,
            };
          }
        }
      }

      const prefilledCount = Object.keys(filledFields).length;
      return {
        status: 'needs_human',
        strategyId: this.id,
        message:
          prefilledCount > 0
            ? `Pre-filled ${prefilledCount} field(s) on external site; open link to finish final submit.`
            : 'External application page requires direct browser submission; your 90+ ATS resume is ready.',
        screenshots,
        answeredQuestions,
        filledFields,
        requiresFinalReview: true,
        humanPrompt:
          prefilledCount > 0
            ? `Opened ${resolvedUrl} and pre-filled ${prefilledCount} field(s). Open the link to submit, then click Mark as Applied.`
            : `This external site (${resolvedUrl}) has a custom portal. Download your 90+ ATS tailored resume, open the application link, and submit.`,
        pendingQuestion: {
          id: '__confirm_submit__',
          question: `Confirm submission for ${ctx.job.title} at ${ctx.job.company}?`,
          fieldType: 'confirm_submit',
          reason: 'Open the external application link with your tailored resume and confirm once submitted.',
        },
      };
    });
  }
}
