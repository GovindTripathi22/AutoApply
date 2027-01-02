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
import { evaluateSubmitOutcome, isLikelySubmitResponse } from '../submitVerification';
import { EmailApplyStrategy } from './emailApplyStrategy';
import type { ApplyStrategy, ApplyStrategyContext } from '../types';

const NEXT_PATTERNS = [/\bnext\b/i, /\bcontinue\b/i, /\bproceed\b/i];
const SUBMIT_PATTERNS = [
  /\bsubmit\s+application\b/i,
  /\bsend\s+application\b/i,
  /\bcomplete\s+application\b/i,
  /\bsubmit\b/i,
  /\bapply\s+now\b/i,
];
const RECRUITING_EMAIL_RE =
  /\b(?:careers|jobs|hiring|talent|recruiting|recruit|people|hr)@[a-z0-9.-]+\.[a-z]{2,}\b/i;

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

    let discoveredRecruitingEmail: string | null = null;

    const browserResult: ApplyStrategyResult = await withPersistentApplyPage(
      settings.playwrightProfileDir,
      async (initialPage, context): Promise<ApplyStrategyResult> => {
      let page = initialPage;
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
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
          status: 'needs_human' as const,
          strategyId: this.id,
          message: `Automation stopped immediately: ${challenge} detected.`,
          screenshots,
          answeredQuestions,
          filledFields,
          challengeDetected: challenge,
          humanPrompt: `Detected ${challenge} on fallback page. Complete verification manually.`,
        };
      }

      let resolved = await resolveFormFrame(page);

      // Follow up to 2 hops from aggregator/listing pages (handles both <a href> and new-tab buttons)
      for (let hop = 0; hop < 2 && resolved.fields.length === 0; hop++) {
        try {
          const applyLink = await page.evaluate(() => {
            const anchors = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
            const scored = anchors
              .map((a) => {
                const href = a.href || '';
                if (!href.startsWith('http') || href.includes('#')) return null;
                const text = (a.textContent || a.getAttribute('aria-label') || '').trim();
                const isApplyText = /\b(apply\s+for\s+this|apply\s+now|submit\s+application|apply\s+on|apply\s+here|apply)\b/i.test(text);
                const isKnownAts = /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters|breezy\.hr|recruitee|rippling|bamboohr/i.test(href);
                if (!isApplyText && !isKnownAts) return null;
                return { href, score: (isKnownAts ? 3 : 0) + (isApplyText ? 2 : 0) };
              })
              .filter((x): x is { href: string; score: number } => Boolean(x))
              .sort((a, b) => b.score - a.score);
            return scored[0]?.href || null;
          });

          if (applyLink && applyLink !== page.url()) {
            await page.goto(applyLink, { waitUntil: 'domcontentloaded' });
            await waitForSpaFormReady(page);
          } else {
            const popupPromise = context.waitForEvent('page', { timeout: 2500 }).catch(() => null);
            const clicked = await clickButtonMatching(page, [
              /\bapply\s+for\s+this\s+job\b/i,
              /\bapply\s+now\b/i,
              /\bapply\s+for\s+position\b/i,
              /^apply$/i,
            ]);
            if (!clicked) break;
            const popup = await popupPromise;
            if (popup) {
              page = popup;
              page.setDefaultTimeout(12_000);
              await page.waitForLoadState('domcontentloaded').catch(() => {});
            }
            await waitForSpaFormReady(page);
          }

          const followedChallenge = await checkPageForChallenge(page);
          if (followedChallenge) {
            return {
              status: 'needs_human' as const,
              strategyId: this.id,
              message: `Automation stopped on external site: ${followedChallenge} detected.`,
              screenshots,
              answeredQuestions,
              filledFields,
              challengeDetected: followedChallenge,
              humanPrompt: `Detected ${followedChallenge} on ${page.url()}. Open the link below to finish applying with your tailored resume.`,
            };
          }
          resolved = await resolveFormFrame(page);
        } catch {
          break;
        }
      }

      let formTarget = resolved.target;
      let fields = resolved.fields;

      if (fields.length > 0) {
        for (let stepIdx = 1; stepIdx <= 3; stepIdx++) {
          await fillDiscoveredFields({
            page: formTarget,
            ctx,
            fields,
            filledFields,
            answeredQuestions,
            allowOptionalUnknown: true,
          });

          const submitNow = await hasButtonMatching(formTarget, SUBMIT_PATTERNS);
          const nextNow = await hasButtonMatching(formTarget, NEXT_PATTERNS);
          if (ctx.mode === 'auto' && nextNow && !submitNow && stepIdx < 3) {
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
          label: 'fallback-prefilled',
          screenshots,
        });
      } else {
        // No form fields found — scan page text & mailto links for a recruiting email address
        discoveredRecruitingEmail = await page
          .evaluate(() => {
            const mailto = Array.from(document.querySelectorAll('a[href^="mailto:"]'))
              .map((a) => (a.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0].trim())
              .find((addr) => addr.includes('@'));
            if (mailto) return mailto;
            const body = document.body?.innerText || '';
            const match = body.match(/\b(?:careers|jobs|hiring|talent|recruiting|recruit|people|hr)@[a-z0-9.-]+\.[a-z]{2,}\b/i);
            return match ? match[0] : null;
          })
          .catch(() => null);
      }

      const resolvedUrl = page.url().startsWith('http') ? page.url() : targetUrl;

      if (ctx.dryRun) {
        return {
          status: 'success' as const,
          strategyId: this.id,
          message: `Dry-run assisted preparation finished (${Object.keys(filledFields).length} field(s) pre-filled; final submit left for human).`,
          screenshots,
          answeredQuestions,
          filledFields,
        };
      }

      if (ctx.approvedFinalSubmit) {
        return {
          status: 'success' as const,
          strategyId: this.id,
          message: `User confirmed manual completion after pre-filling ${Object.keys(filledFields).length} field(s).`,
          screenshots,
          answeredQuestions,
          filledFields,
        };
      }

      // In autonomous mode, attempt to submit if we filled real form fields cleanly
      if (ctx.mode === 'auto' && Object.keys(filledFields).length > 0) {
        const submitTarget = (await hasButtonMatching(formTarget, SUBMIT_PATTERNS))
          ? formTarget
          : (await hasButtonMatching(page.mainFrame(), SUBMIT_PATTERNS))
            ? page.mainFrame()
            : null;
        if (submitTarget) {
          const preSubmitUrl = page.url();
          let observedSubmitPostOk = false;
          const onResponse = (resp: {
            url: () => string;
            request: () => { method: () => string };
            status: () => number;
          }) => {
            try {
              if (isLikelySubmitResponse(resp.request().method(), resp.status(), resp.url())) {
                observedSubmitPostOk = true;
              }
            } catch {
              // Ignore response inspection errors
            }
          };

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
                    return (
                      s.display !== 'none' &&
                      s.visibility !== 'hidden' &&
                      r.width > 0 &&
                      r.height > 0
                    );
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

          let evaluation = evaluateSubmitOutcome({
            preSubmitUrl,
            currentUrl: preSubmitUrl,
            bodyText: '',
            invalidCount: 0,
            alertTexts: [],
            observedSubmitPostOk: false,
            submitStillPresent: true,
          });
          let postChallenge: string | null = null;

          page.on('response', onResponse);
          try {
            await clickButtonMatching(submitTarget, SUBMIT_PATTERNS).catch(() => {});
            const maxWaitMs = 4500;
            const pollMs = 300;
            for (let elapsed = 0; elapsed < maxWaitMs; elapsed += pollMs) {
              await page.waitForTimeout(pollMs);
              const primaryCheck = await inspectTarget(submitTarget);
              const mainCheck =
                submitTarget !== page.mainFrame()
                  ? await inspectTarget(page.mainFrame())
                  : primaryCheck;
              const submitStillPresent = Boolean(
                await hasButtonMatching(submitTarget, SUBMIT_PATTERNS).catch(() => null)
              );
              postChallenge = await checkPageForChallenge(page).catch(() => null);
              evaluation = evaluateSubmitOutcome({
                preSubmitUrl,
                currentUrl: mainCheck.url,
                bodyText: `${primaryCheck.bodySnippet} ${mainCheck.bodySnippet}`,
                invalidCount:
                  primaryCheck.invalidCount +
                  (submitTarget !== page.mainFrame() ? mainCheck.invalidCount : 0),
                alertTexts: [...primaryCheck.alertTexts, ...mainCheck.alertTexts],
                observedSubmitPostOk,
                submitStillPresent,
                postChallenge,
              });
              if (
                evaluation.confirmed ||
                postChallenge ||
                (evaluation.hasValidationError && elapsed >= 600)
              ) {
                break;
              }
            }
          } finally {
            page.off('response', onResponse);
          }

          await captureApplyScreenshot({
            page,
            screenshotsDir: ctx.screenshotsDir,
            queueItemId: ctx.queueItemId,
            step: screenshots.length + 1,
            label: 'fallback-submitted',
            screenshots,
          });

          if (evaluation.confirmed) {
            return {
              status: 'success' as const,
              strategyId: this.id,
              message: `Auto-filled ${Object.keys(filledFields).length} field(s) and verified submission on ${resolvedUrl}.`,
              screenshots,
              answeredQuestions,
              filledFields,
            };
          }

          return {
            status: 'needs_human' as const,
            strategyId: this.id,
            message: evaluation.hasValidationError
              ? `External form showed validation errors after submit: ${evaluation.reason}`
              : evaluation.reason,
            screenshots,
            answeredQuestions,
            filledFields,
            challengeDetected: postChallenge ?? undefined,
            requiresFinalReview: true,
            humanPrompt: postChallenge
              ? `Detected ${postChallenge} after submit on ${resolvedUrl}. Complete verification manually.`
              : evaluation.hasValidationError
                ? `Form validation blocked submission (${evaluation.reason}). Review the screenshot and submit manually.`
                : `Submission could not be confirmed automatically on ${resolvedUrl}. Check the screenshot and confirm if submitted.`,
            pendingQuestion: {
              id: '__confirm_submit__',
              question: `Confirm submission for ${ctx.job.title} at ${ctx.job.company}?`,
              fieldType: 'confirm_submit' as const,
              reason: evaluation.reason,
            },
          };
        }
      }

      const prefilledCount = Object.keys(filledFields).length;
      return {
        status: 'needs_human' as const,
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
          fieldType: 'confirm_submit' as const,
          reason: 'Open the external application link with your tailored resume and confirm once submitted.',
        },
      };
    });

    // If no browser form was found, check if a recruiting email exists (page or JD) and mail is configured
    if (browserResult.status === 'needs_human' && Object.keys(filledFields).length === 0) {
      const jdEmailMatch = (ctx.job.description || '').match(RECRUITING_EMAIL_RE);
      const fallbackEmail = discoveredRecruitingEmail || jdEmailMatch?.[0] || null;
      const mailConfigured = Boolean(
        (settings.smtpHost && settings.smtpUser && ctx.deps.settingsStore.getSecret('smtp_password')) ||
          ctx.deps.settingsStore.getSecret('gmail_access_token')
      );

      if (fallbackEmail && mailConfigured) {
        const emailStrategy = new EmailApplyStrategy();
        const emailCtx: ApplyStrategyContext = {
          ...ctx,
          job: {
            ...ctx.job,
            applyUrl: `mailto:${fallbackEmail}`,
          },
        };
        const emailResult = await emailStrategy.apply(emailCtx);
        if (emailResult.status === 'success') {
          return {
            ...emailResult,
            screenshots: [...screenshots, ...emailResult.screenshots],
          };
        }
      }
    }

    return browserResult;
  }
}
