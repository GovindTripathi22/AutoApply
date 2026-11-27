import fs from 'fs';
import path from 'path';
import type { BrowserContext, Frame, Page } from 'playwright';
import type {
  ApplyAnsweredItem,
  ApplyPendingQuestion,
  ApplyStepScreenshot,
} from '@autoapply/shared';
import { launchPersistentBrowserContext } from '@autoapply/connectors';
import { detectChallengeOrCaptcha } from './safetyRails';
import { isEeoDemographicQuestion, resolveScreeningQuestion } from './screeningQa';
import type { ApplyStrategyContext } from './types';

export type PlaywrightTarget = Page | Frame;

export interface DiscoveredFormField {
  key: string;
  selector: string;
  tagName: 'input' | 'select' | 'textarea' | 'combobox' | 'button_group';
  inputType: string;
  label: string;
  name: string;
  id: string;
  placeholder: string;
  required: boolean;
  value: string;
  options?: string[];
  radioGroupQuestion?: string;
}

const IGNORED_FRAME_HOST_RE =
  /recaptcha|hcaptcha|googletagmanager|doubleclick|googlesyndication|facebook\.net|intercom|drift\.com|hubspot|segment\.|hotjar|sentry\.io|stripe\.com|cloudflare/i;

const ATS_EMBED_FRAME_RE =
  /greenhouse\.io|ashbyhq\.com|lever\.co|workable\.com|smartrecruiters|breezy\.hr|recruitee|rippling|bamboohr|jazzhr|comeet|icims|jobvite|embed\/job_app/i;

export async function withPersistentApplyPage<T>(
  profileDir: string,
  fn: (page: Page, context: BrowserContext) => Promise<T>
): Promise<T> {
  const context = await launchPersistentBrowserContext(
    profileDir || './data/playwright-profile',
    {
      headless: true,
      viewport: { width: 1280, height: 860 },
    }
  );

  try {
    const existing = context.pages();
    const page = existing[0] ?? (await context.newPage());
    page.setDefaultTimeout(12_000);
    return await fn(page, context);
  } finally {
    await context.close();
  }
}

export async function captureApplyScreenshot(params: {
  page: Page;
  screenshotsDir: string;
  queueItemId: number;
  step: number;
  label: string;
  screenshots: ApplyStepScreenshot[];
}): Promise<ApplyStepScreenshot> {
  fs.mkdirSync(params.screenshotsDir, { recursive: true });
  const safeLabel = params.label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const fileName = `apply-${params.queueItemId}-step-${params.step}-${safeLabel || 'view'}.png`;
  const imagePath = path.join(params.screenshotsDir, fileName);

  await params.page.screenshot({ path: imagePath, fullPage: false });
  const entry: ApplyStepScreenshot = {
    step: params.step,
    label: params.label,
    imagePath,
    timestamp: new Date().toISOString(),
    url: params.page.url(),
  };
  params.screenshots.push(entry);
  return entry;
}

export async function checkPageForChallenge(page: Page): Promise<string | null> {
  const inspection = await page
    .evaluate(() => {
      // Check for an actually visible interactive CAPTCHA/Turnstile challenge iframe
      const challengeIframes = Array.from(
        document.querySelectorAll(
          'iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com/captcha"], iframe[src*="challenges.cloudflare.com"]'
        )
      );
      for (const iframe of challengeIframes) {
        const s = window.getComputedStyle(iframe);
        const r = iframe.getBoundingClientRect();
        if (
          s.display !== 'none' &&
          s.visibility !== 'hidden' &&
          Number(s.opacity || '1') > 0 &&
          r.width >= 150 &&
          r.height >= 120
        ) {
          return { interactiveCaptcha: true, visibleText: '' };
        }
      }

      // Extract visible text excluding passive .grecaptcha-badge widgets
      const clone = document.body?.cloneNode(true) as HTMLElement | null;
      if (clone) {
        clone.querySelectorAll('.grecaptcha-badge, script, style, noscript').forEach((n) => n.remove());
      }
      return {
        interactiveCaptcha: false,
        visibleText: clone?.innerText ?? document.body?.innerText ?? '',
      };
    })
    .catch(() => ({ interactiveCaptcha: false, visibleText: '' }));

  if (inspection.interactiveCaptcha) {
    return 'CAPTCHA challenge';
  }
  const htmlTitle = await page.title().catch(() => '');
  return detectChallengeOrCaptcha(`${htmlTitle}\n${inspection.visibleText}`);
}

export async function waitForSpaFormReady(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 350));
}

export async function resolveFormFrame(
  page: Page
): Promise<{ target: PlaywrightTarget; fields: DiscoveredFormField[] }> {
  const mainFields = await extractVisibleFormFields(page.mainFrame()).catch(() => [] as DiscoveredFormField[]);
  if (mainFields.length > 0) {
    return { target: page.mainFrame(), fields: mainFields };
  }

  // Inspect child iframes (Greenhouse /embed/job_app, Ashby embeds, Workable embeds, etc.)
  const childFrames = page.frames().filter((f) => {
    if (f === page.mainFrame() || f.isDetached()) return false;
    const url = f.url() || '';
    if (!url || url === 'about:blank' || IGNORED_FRAME_HOST_RE.test(url)) return false;
    return true;
  });

  // Sort known ATS embed frames first
  childFrames.sort((a, b) => {
    const aAts = ATS_EMBED_FRAME_RE.test(a.url()) ? 0 : 1;
    const bAts = ATS_EMBED_FRAME_RE.test(b.url()) ? 0 : 1;
    return aAts - bAts;
  });

  let bestTarget: PlaywrightTarget = page.mainFrame();
  let bestFields: DiscoveredFormField[] = mainFields;

  for (const frame of childFrames) {
    const fields = await extractVisibleFormFields(frame).catch(() => [] as DiscoveredFormField[]);
    if (fields.length > bestFields.length) {
      bestTarget = frame;
      bestFields = fields;
      if (fields.length >= 3) break;
    }
  }

  return { target: bestTarget, fields: bestFields };
}

export async function extractVisibleFormFields(target: PlaywrightTarget): Promise<DiscoveredFormField[]> {
  return target.evaluate(() => {
    const results: DiscoveredFormField[] = [];
    const elements = Array.from(document.querySelectorAll('input, select, textarea'));

    const isElementVisible = (el: Element, allowFileHidden = false): boolean => {
      let curr: Element | null = allowFileHidden ? el.parentElement : el;
      while (curr) {
        const s = window.getComputedStyle(curr);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        curr = curr.parentElement;
      }
      if (!allowFileHidden) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) return false;
      }
      return true;
    };

    const resolveLabelForElement = (el: Element, id: string, placeholder: string, name: string): string => {
      let label = '';
      if (id) {
        const explicit = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (explicit?.textContent?.trim()) label = explicit.textContent.trim();
      }
      if (!label) {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const texts = labelledBy
            .split(/\s+/)
            .map((refId) => document.getElementById(refId)?.textContent?.trim() || '')
            .filter(Boolean);
          if (texts.length > 0) label = texts.join(' ');
        }
      }
      if (!label) {
        const wrapped = el.closest('label');
        if (wrapped?.textContent?.trim()) label = wrapped.textContent.trim();
      }
      if (!label) {
        const aria = el.getAttribute('aria-label');
        if (aria?.trim()) label = aria.trim();
      }
      if (!label) {
        const group = el.closest(
          '[role="group"], .field, .form-group, .application-question, fieldset, [class*="fieldEntry"], [class*="field-entry"], [class*="formField"], [class*="question"]'
        );
        const legendOrLabel = group?.querySelector('label, legend, .label, h3, h4, p, [class*="label"]');
        if (legendOrLabel?.textContent?.trim()) label = legendOrLabel.textContent.trim();
      }
      if (!label) {
        label = (placeholder || name || id || '').trim();
      }
      return label.replace(/\s+/g, ' ').replace(/\*+$/g, '').trim();
    };

    elements.forEach((el, idx) => {
      const inputTypeCheck = (el.getAttribute('type') || '').toLowerCase();
      if (!isElementVisible(el, inputTypeCheck === 'file')) return;

      const rawTag = el.tagName.toLowerCase() as 'input' | 'select' | 'textarea';
      const inputType = (el.getAttribute('type') || (rawTag === 'select' ? 'select' : rawTag)).toLowerCase();
      if (inputType === 'hidden' || inputType === 'submit' || inputType === 'button') return;

      const role = (el.getAttribute('role') || '').toLowerCase();
      const ariaAutocomplete = (el.getAttribute('aria-autocomplete') || '').toLowerCase();
      const ariaHasPopup = (el.getAttribute('aria-haspopup') || '').toLowerCase();
      const isCombobox =
        rawTag === 'input' &&
        (role === 'combobox' || ariaAutocomplete === 'list' || ariaHasPopup === 'listbox');

      const tag: DiscoveredFormField['tagName'] = isCombobox ? 'combobox' : rawTag;
      const id = el.getAttribute('id') || '';
      const name = el.getAttribute('name') || '';
      const placeholder = el.getAttribute('placeholder') || '';
      const label = resolveLabelForElement(el, id, placeholder, name);

      const required =
        el.hasAttribute('required') ||
        el.getAttribute('aria-required') === 'true' ||
        /\*\s*$/.test(
          (id ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent : '') || ''
        );

      let selector = '';
      if (id) selector = `#${CSS.escape(id)}`;
      else if (name) selector = `${rawTag}[name="${CSS.escape(name)}"]`;
      else {
        el.setAttribute('data-autoapply-idx', String(idx));
        selector = `[data-autoapply-idx="${idx}"]`;
      }

      let options: string[] | undefined;
      if (rawTag === 'select') {
        options = Array.from((el as HTMLSelectElement).options)
          .map((o) => (o.textContent || o.value || '').trim())
          .filter(Boolean);
      }

      const value =
        rawTag === 'select'
          ? (el as HTMLSelectElement).value
          : inputType === 'checkbox' || inputType === 'radio'
            ? (el as HTMLInputElement).checked
              ? (el as HTMLInputElement).value || 'on'
              : ''
            : (el as HTMLInputElement | HTMLTextAreaElement).value || '';

      let radioGroupQuestion: string | undefined;
      if (inputType === 'radio') {
        const group = el.closest(
          '[role="radiogroup"], [role="group"], fieldset, .field, .form-group, .application-question, [class*="fieldEntry"], [class*="field-entry"]'
        );
        const groupHeading = group?.querySelector('legend, h3, h4, .question-title, .field-label, p, [class*="label"]');
        const headingText = groupHeading?.textContent?.replace(/\s+/g, ' ').trim();
        if (headingText && headingText.toLowerCase() !== label.toLowerCase()) {
          radioGroupQuestion = headingText;
        }
      }

      results.push({
        key: label || name || id || `field-${idx}`,
        selector,
        tagName: tag,
        inputType,
        label,
        name,
        id,
        placeholder,
        required,
        value,
        options,
        radioGroupQuestion,
      });
    });

    // Discover custom button-based comboboxes (e.g. button[role="combobox"] or button[aria-haspopup="listbox"])
    const customCombos = Array.from(
      document.querySelectorAll('button[role="combobox"], button[aria-haspopup="listbox"], div[role="combobox"]')
    );
    customCombos.forEach((el, cIdx) => {
      if (!isElementVisible(el, false)) return;
      if (el.querySelector('input, select')) return; // already captured via inner input
      const id = el.getAttribute('id') || '';
      const name = el.getAttribute('name') || '';
      const label = resolveLabelForElement(el, id, '', name);
      if (!label) return;
      el.setAttribute('data-autoapply-combo', String(cIdx));
      const selector = `[data-autoapply-combo="${cIdx}"]`;
      const currentText = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const isPlaceholder = /^(select|choose|--|please select)/i.test(currentText);
      results.push({
        key: label || `combo-${cIdx}`,
        selector,
        tagName: 'combobox',
        inputType: 'combobox',
        label,
        name,
        id,
        placeholder: isPlaceholder ? currentText : '',
        required: el.getAttribute('aria-required') === 'true',
        value: isPlaceholder ? '' : currentText,
      });
    });

    // Discover Ashby / Lever / Modern ATS Yes/No button-group toggles
    const groupContainers = Array.from(
      document.querySelectorAll(
        '[class*="fieldEntry"], [class*="field-entry"], [class*="yesno"], [class*="boolean"], [role="group"], fieldset, .application-question, .form-group, .field'
      )
    );
    groupContainers.forEach((container, gIdx) => {
      if (!isElementVisible(container, false)) return;
      if (container.querySelector('input:not([type="hidden"]), select, textarea')) return;

      const btns = Array.from(container.querySelectorAll('button')).filter((b) => {
        if (!isElementVisible(b, false)) return false;
        const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
        return t.length > 0 && t.length <= 24;
      });
      if (btns.length < 2 || btns.length > 4) return;

      const btnLabels = btns.map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim());
      const hasYesNo =
        btnLabels.some((t) => /^yes$/i.test(t)) && btnLabels.some((t) => /^no$/i.test(t));
      if (!hasYesNo) return;

      const headingEl = container.querySelector('label, legend, h3, h4, p, [class*="label"], span');
      const question = (headingEl?.textContent || '').replace(/\s+/g, ' ').replace(/\*+$/g, '').trim();
      if (!question || question.length < 4 || /^(yes|no)$/i.test(question)) return;

      const alreadySelected = btns.some(
        (b) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('data-selected') === 'true'
      );
      if (alreadySelected) return;

      container.setAttribute('data-autoapply-btngroup', String(gIdx));
      results.push({
        key: question,
        selector: `[data-autoapply-btngroup="${gIdx}"]`,
        tagName: 'button_group',
        inputType: 'button_group',
        label: question,
        name: `btngroup-${gIdx}`,
        id: `btngroup-${gIdx}`,
        placeholder: '',
        required: /\*/.test(headingEl?.textContent || '') || container.getAttribute('aria-required') === 'true',
        value: '',
        options: btnLabels,
      });
    });

    return results;
  });
}

async function fillCustomCombobox(
  target: PlaywrightTarget,
  selector: string,
  answer: string
): Promise<string | null> {
  const locator = target.locator(selector).first();
  await locator.click({ timeout: 4000 }).catch(() => {});

  const tagName = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
  if (tagName === 'input') {
    await locator.fill(answer, { timeout: 4000 }).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 250));

  const picked = await target
    .evaluate((wanted) => {
      const lower = wanted.trim().toLowerCase();
      const optionEls = Array.from(
        document.querySelectorAll(
          '[role="option"], [role="listbox"] li, [class*="option" i], [class*="menu"] [role="menuitem"]'
        )
      ).filter((el) => {
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });

      const exact = optionEls.find((el) => (el.textContent || '').trim().toLowerCase() === lower);
      const partial =
        exact ||
        optionEls.find((el) => (el.textContent || '').trim().toLowerCase().includes(lower)) ||
        optionEls.find((el) => {
          const t = (el.textContent || '').trim().toLowerCase();
          return t.length >= 2 && lower.includes(t);
        });

      const chosen = partial || (optionEls.length === 1 ? optionEls[0] : null);
      if (chosen) {
        (chosen as HTMLElement).click();
        return (chosen.textContent || '').replace(/\s+/g, ' ').trim();
      }
      return null;
    }, answer)
    .catch(() => null);

  if (picked) return picked;

  if (tagName === 'input') {
    await locator.press('Enter').catch(() => {});
    return answer;
  }
  return null;
}

export async function fillDiscoveredFields(params: {
  page: PlaywrightTarget;
  ctx: ApplyStrategyContext;
  fields: DiscoveredFormField[];
  filledFields: Record<string, string>;
  answeredQuestions: ApplyAnsweredItem[];
  allowOptionalUnknown?: boolean;
}): Promise<{ pendingQuestion?: ApplyPendingQuestion }> {
  const { page, ctx, fields, filledFields, answeredQuestions } = params;
  const settings = ctx.deps.settingsStore.getSettings();
  const llmProvider = ctx.deps.llmProviderFactory?.();
  const autoMode = ctx.mode === 'auto';

  let resumeUploaded = false;
  let coverUploaded = false;

  for (const field of fields) {
    const meta = `${field.label} ${field.name} ${field.id} ${field.placeholder}`.toLowerCase();

    // Handle file inputs (resume & cover letter)
    if (field.inputType === 'file') {
      if (
        (meta.includes('cover') || meta.includes('letter')) &&
        ctx.docs.coverLetterPdfPath &&
        fs.existsSync(ctx.docs.coverLetterPdfPath)
      ) {
        if (!coverUploaded) {
          await page.locator(field.selector).first().setInputFiles(ctx.docs.coverLetterPdfPath).catch(() => {});
          filledFields[field.key] = path.basename(ctx.docs.coverLetterPdfPath);
          coverUploaded = true;
        }
      } else if (ctx.docs.resumePdfPath && fs.existsSync(ctx.docs.resumePdfPath)) {
        if (!resumeUploaded || meta.includes('resume') || meta.includes('cv')) {
          await page.locator(field.selector).first().setInputFiles(ctx.docs.resumePdfPath).catch(() => {});
          filledFields[field.key] = path.basename(ctx.docs.resumePdfPath);
          resumeUploaded = true;
        }
      }
      continue;
    }

    // Handle cover letter textarea
    if (
      field.tagName === 'textarea' &&
      (meta.includes('cover letter') || meta.includes('cover_letter') || meta.includes('coverletter'))
    ) {
      await page.locator(field.selector).first().fill(ctx.docs.coverLetterText, { timeout: 4000 }).catch(() => {});
      filledFields[field.key] = `Cover letter (${ctx.docs.coverLetterText.length} chars)`;
      continue;
    }

    // Handle checkboxes (consent / privacy / terms / acknowledge / required — skip marketing opt-ins)
    if (field.inputType === 'checkbox') {
      const isMarketing = /\b(newsletter|marketing|promotional|sms|text messages|job alerts|future opportunities|talent community)\b/i.test(meta);
      const isConsent = /\b(consent|terms|privacy|acknowledge|agree|gdpr|certify|confirm|policy|declaration|retain|data processing)\b/i.test(meta);
      if (!isMarketing && (isConsent || field.required)) {
        await page.locator(field.selector).first().check({ timeout: 3000 }).catch(async () => {
          await page.locator(field.selector).first().click({ timeout: 3000 }).catch(() => {});
        });
        filledFields[field.key] = 'checked';
      }
      continue;
    }

    // Handle radio buttons grouped by name below
    if (field.inputType === 'radio') {
      continue;
    }

    // Handle Ashby / modern ATS Yes/No button groups
    if (field.tagName === 'button_group') {
      const questionText = field.label;
      if (!questionText) continue;

      const resolution = await resolveScreeningQuestion({
        questionId: field.id || questionText,
        question: questionText,
        fieldType: 'radio',
        options: field.options,
        humanAnswers: ctx.humanAnswers,
        profileVault: ctx.deps.profileVault,
        profile: ctx.profile,
        skills: ctx.skills,
        projects: ctx.projects,
        job: ctx.job,
        llmProvider,
        activeProviderId: settings.activeProvider,
        ollamaBaseUrl: settings.ollamaBaseUrl,
        autoMode,
      });

      if (resolution.resolved && resolution.answer !== undefined) {
        const wanted = resolution.answer.trim().toLowerCase();
        const clickedLabel = await page
          .evaluate(
            ({ sel, targetAns }) => {
              const container = document.querySelector(sel);
              if (!container) return null;
              const btns = Array.from(container.querySelectorAll('button'));
              const match =
                btns.find((b) => (b.textContent || '').trim().toLowerCase() === targetAns) ||
                btns.find((b) => (b.textContent || '').trim().toLowerCase().includes(targetAns)) ||
                btns.find((b) => {
                  const t = (b.textContent || '').trim().toLowerCase();
                  return t.length > 0 && targetAns.includes(t);
                });
              if (match) {
                match.click();
                return (match.textContent || '').trim();
              }
              return null;
            },
            { sel: field.selector, targetAns: wanted }
          )
          .catch(() => null);

        if (clickedLabel) {
          filledFields[field.key] = clickedLabel;
          answeredQuestions.push({
            question: questionText,
            answer: clickedLabel,
            source: resolution.source ?? 'profile',
            savedToAnswerBank: Boolean(resolution.savedToAnswerBank),
          });
          continue;
        }
      }

      if ((field.required || resolution.pendingQuestion?.fieldType === 'legal') && !params.allowOptionalUnknown) {
        return {
          pendingQuestion: resolution.pendingQuestion,
        };
      }
      continue;
    }

    const questionText = field.label || field.placeholder || field.name || field.id;
    if (!questionText) continue;

    // Resolve via Answer Bank -> Legal Guard -> Profile -> LLM -> Needs Human
    const resolution = await resolveScreeningQuestion({
      questionId: field.id || field.name || questionText,
      question: questionText,
      fieldType: field.tagName === 'select' || field.tagName === 'combobox' ? 'select' : 'text',
      options: field.options,
      humanAnswers: ctx.humanAnswers,
      profileVault: ctx.deps.profileVault,
      profile: ctx.profile,
      skills: ctx.skills,
      projects: ctx.projects,
      job: ctx.job,
      llmProvider,
      activeProviderId: settings.activeProvider,
      ollamaBaseUrl: settings.ollamaBaseUrl,
      autoMode,
    });

    if (resolution.resolved && resolution.answer !== undefined) {
      if (field.tagName === 'combobox') {
        const picked = await fillCustomCombobox(page, field.selector, resolution.answer);
        filledFields[field.key] = picked ?? resolution.answer;
      } else if (field.tagName === 'select') {
        const selected = await page.evaluate(
          ({ sel, wanted }) => {
            const el = document.querySelector(sel) as HTMLSelectElement | null;
            if (!el) return null;
            const lower = wanted.toLowerCase();
            const opt =
              Array.from(el.options).find(
                (o) => o.value.toLowerCase() === lower || (o.textContent ?? '').trim().toLowerCase() === lower
              ) ||
              Array.from(el.options).find((o) => (o.textContent ?? '').toLowerCase().includes(lower));
            if (opt) {
              el.value = opt.value;
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return opt.textContent?.trim() || opt.value;
            }
            return null;
          },
          { sel: field.selector, wanted: resolution.answer }
        );
        filledFields[field.key] = selected ?? resolution.answer;
      } else {
        const locator = page.locator(field.selector).first();
        await locator.fill(resolution.answer, { timeout: 4000 }).catch(() => {});
        filledFields[field.key] = resolution.answer;
      }

      if (!['profile'].includes(resolution.source ?? '') || isEeoDemographicQuestion(questionText)) {
        answeredQuestions.push({
          question: questionText,
          answer: resolution.answer,
          source: resolution.source ?? 'profile',
          savedToAnswerBank: Boolean(resolution.savedToAnswerBank),
        });
      }
      continue;
    }

    if ((field.required || resolution.pendingQuestion?.fieldType === 'legal') && !params.allowOptionalUnknown) {
      return {
        pendingQuestion: resolution.pendingQuestion,
      };
    }
  }

  // Handle grouped radio button questions (e.g. work authorization / sponsorship Yes/No)
  const radioGroups = new Map<string, DiscoveredFormField[]>();
  for (const field of fields) {
    if (field.inputType !== 'radio') continue;
    const groupKey = field.name || field.radioGroupQuestion || field.label || field.id;
    if (!groupKey) continue;
    const list = radioGroups.get(groupKey) ?? [];
    list.push(field);
    radioGroups.set(groupKey, list);
  }

  for (const [groupKey, groupFields] of radioGroups.entries()) {
    if (groupFields.some((f) => Boolean(f.value))) continue; // already selected
    const questionText =
      groupFields.find((f) => f.radioGroupQuestion)?.radioGroupQuestion ||
      groupFields[0]?.name ||
      groupFields[0]?.label ||
      groupKey;
    const optionLabels = groupFields.map((f) => f.label || f.value || 'Option').filter(Boolean);
    const isRequired = groupFields.some((f) => f.required);

    const resolution = await resolveScreeningQuestion({
      questionId: groupKey,
      question: questionText,
      fieldType: 'radio',
      options: optionLabels,
      humanAnswers: ctx.humanAnswers,
      profileVault: ctx.deps.profileVault,
      profile: ctx.profile,
      skills: ctx.skills,
      projects: ctx.projects,
      job: ctx.job,
      llmProvider,
      activeProviderId: settings.activeProvider,
      ollamaBaseUrl: settings.ollamaBaseUrl,
      autoMode,
    });

    if (resolution.resolved && resolution.answer !== undefined) {
      const wanted = resolution.answer.trim().toLowerCase();
      const matched =
        groupFields.find((f) => f.label.trim().toLowerCase() === wanted) ??
        groupFields.find((f) => f.label.trim().toLowerCase().includes(wanted)) ??
        groupFields.find((f) => wanted.includes(f.label.trim().toLowerCase()) && f.label.trim().length > 0);
      if (matched) {
        await page.locator(matched.selector).first().check({ timeout: 3000 }).catch(async () => {
          await page.locator(matched.selector).first().click({ timeout: 3000 }).catch(() => {});
        });
        filledFields[questionText] = matched.label || resolution.answer;
        answeredQuestions.push({
          question: questionText,
          answer: matched.label || resolution.answer,
          source: resolution.source ?? 'profile',
          savedToAnswerBank: Boolean(resolution.savedToAnswerBank),
        });
        continue;
      }
    }

    if ((isRequired || resolution.pendingQuestion?.fieldType === 'legal') && !params.allowOptionalUnknown) {
      return {
        pendingQuestion:
          resolution.pendingQuestion ?? {
            id: groupKey,
            question: questionText,
            fieldType: 'radio',
            options: optionLabels,
            reason: 'Required radio selection needs your confirmation.',
          },
      };
    }
  }

  return {};
}

export async function clickButtonMatching(
  target: PlaywrightTarget,
  patterns: RegExp[]
): Promise<string | null> {
  for (const regex of patterns) {
    const clickedText = await target.evaluate((src) => {
      const re = new RegExp(src.source, src.flags);
      const candidates = Array.from(
        document.querySelectorAll('button, input[type="submit"], a[role="button"]')
      );
      for (const el of candidates) {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          rect.width === 0 ||
          rect.height === 0
        ) {
          continue;
        }
        if ((el as HTMLButtonElement).disabled) continue;
        const label =
          (el.tagName === 'INPUT'
            ? (el as HTMLInputElement).value
            : el.textContent) ?? '';
        const clean = label.replace(/\s+/g, ' ').trim();
        if (clean && re.test(clean)) {
          (el as HTMLElement).click();
          return clean;
        }
      }
      return null;
    }, { source: regex.source, flags: regex.flags });

    if (clickedText) {
      await new Promise((r) => setTimeout(r, 200));
      return clickedText;
    }
  }
  return null;
}

export async function hasButtonMatching(
  target: PlaywrightTarget,
  patterns: RegExp[]
): Promise<string | null> {
  for (const regex of patterns) {
    const label = await target.evaluate((src) => {
      const re = new RegExp(src.source, src.flags);
      const candidates = Array.from(
        document.querySelectorAll('button, input[type="submit"], a[role="button"]')
      );
      for (const el of candidates) {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          rect.width === 0 ||
          rect.height === 0
        ) {
          continue;
        }
        const text =
          (el.tagName === 'INPUT'
            ? (el as HTMLInputElement).value
            : el.textContent) ?? '';
        const clean = text.replace(/\s+/g, ' ').trim();
        if (clean && re.test(clean)) return clean;
      }
      return null;
    }, { source: regex.source, flags: regex.flags });
    if (label) return label;
  }
  return null;
}

