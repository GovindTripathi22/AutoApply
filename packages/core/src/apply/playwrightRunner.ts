import fs from 'fs';
import path from 'path';
import type { BrowserContext, Page } from 'playwright';
import type {
  ApplyAnsweredItem,
  ApplyPendingQuestion,
  ApplyStepScreenshot,
} from '@autoapply/shared';
import { resolveChromiumExecutablePath } from '../documents/pdfRenderer';
import { detectChallengeOrCaptcha } from './safetyRails';
import { isEeoDemographicQuestion, resolveScreeningQuestion } from './screeningQa';
import type { ApplyStrategyContext } from './types';

export interface DiscoveredFormField {
  key: string;
  selector: string;
  tagName: 'input' | 'select' | 'textarea';
  inputType: string;
  label: string;
  name: string;
  id: string;
  placeholder: string;
  required: boolean;
  value: string;
  options?: string[];
}

export async function withPersistentApplyPage<T>(
  profileDir: string,
  fn: (page: Page, context: BrowserContext) => Promise<T>
): Promise<T> {
  const { chromium } = await import('playwright');
  const resolvedProfile = path.resolve(profileDir || './data/playwright-profile');
  fs.mkdirSync(resolvedProfile, { recursive: true });
  const executablePath = resolveChromiumExecutablePath(chromium.executablePath());

  const context = await chromium.launchPersistentContext(resolvedProfile, {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    viewport: { width: 1280, height: 860 },
  });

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
  const visibleText = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  const htmlTitle = await page.title().catch(() => '');
  return detectChallengeOrCaptcha(`${htmlTitle}\n${visibleText}`);
}

export async function extractVisibleFormFields(page: Page): Promise<DiscoveredFormField[]> {
  return page.evaluate(() => {
    const results: DiscoveredFormField[] = [];
    const elements = Array.from(document.querySelectorAll('input, select, textarea'));

    const isVisible = (el: Element): boolean => {
      const hasHiddenAncestor = (start: Element | null): boolean => {
        let curr: Element | null = start;
        while (curr) {
          const s = window.getComputedStyle(curr);
          if (s.display === 'none' || s.visibility === 'hidden') return true;
          curr = curr.parentElement;
        }
        return false;
      };

      if ((el as HTMLInputElement).type === 'file') {
        return !hasHiddenAncestor(el.parentElement);
      }
      if (hasHiddenAncestor(el)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    };

    const getLabelText = (el: Element): string => {
      const id = el.getAttribute('id');
      if (id) {
        const explicit = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (explicit?.textContent?.trim()) return explicit.textContent.trim();
      }
      const wrapped = el.closest('label');
      if (wrapped?.textContent?.trim()) return wrapped.textContent.trim();
      const aria = el.getAttribute('aria-label');
      if (aria?.trim()) return aria.trim();
      const group = el.closest('[role="group"], .field, .form-group, .application-question, fieldset');
      const legendOrLabel = group?.querySelector('label, legend, .label, h3, h4, p');
      if (legendOrLabel?.textContent?.trim()) return legendOrLabel.textContent.trim();
      return (
        el.getAttribute('placeholder') ||
        el.getAttribute('name') ||
        el.getAttribute('id') ||
        ''
      ).trim();
    };

    elements.forEach((el, idx) => {
      if (!isVisible(el)) return;
      const tag = el.tagName.toLowerCase() as 'input' | 'select' | 'textarea';
      const inputType = (el.getAttribute('type') || (tag === 'select' ? 'select' : tag)).toLowerCase();
      if (inputType === 'hidden' || inputType === 'submit' || inputType === 'button') return;

      const id = el.getAttribute('id') || '';
      const name = el.getAttribute('name') || '';
      const placeholder = el.getAttribute('placeholder') || '';
      const label = getLabelText(el);
      const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';

      let selector = '';
      if (id) selector = `#${CSS.escape(id)}`;
      else if (name) selector = `${tag}[name="${CSS.escape(name)}"]`;
      else {
        el.setAttribute('data-autoapply-idx', String(idx));
        selector = `[data-autoapply-idx="${idx}"]`;
      }

      let options: string[] | undefined;
      if (tag === 'select') {
        options = Array.from((el as HTMLSelectElement).options)
          .map((o) => (o.textContent || o.value || '').trim())
          .filter(Boolean);
      }

      const value =
        tag === 'select'
          ? (el as HTMLSelectElement).value
          : inputType === 'checkbox' || inputType === 'radio'
            ? (el as HTMLInputElement).checked
              ? (el as HTMLInputElement).value || 'on'
              : ''
            : (el as HTMLInputElement | HTMLTextAreaElement).value || '';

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
      });
    });

    return results;
  });
}

export async function fillDiscoveredFields(params: {
  page: Page;
  ctx: ApplyStrategyContext;
  fields: DiscoveredFormField[];
  filledFields: Record<string, string>;
  answeredQuestions: ApplyAnsweredItem[];
  allowOptionalUnknown?: boolean;
}): Promise<{ pendingQuestion?: ApplyPendingQuestion }> {
  const { page, ctx, fields, filledFields, answeredQuestions } = params;
  const settings = ctx.deps.settingsStore.getSettings();
  const llmProvider = ctx.deps.llmProviderFactory?.();

  let resumeUploaded = false;
  let coverUploaded = false;

  for (const field of fields) {
    const meta = `${field.label} ${field.name} ${field.id} ${field.placeholder}`.toLowerCase();

    // Handle file inputs (resume & cover letter)
    if (field.inputType === 'file') {
      if ((meta.includes('cover') || meta.includes('letter')) && ctx.docs.coverLetterPdfPath && fs.existsSync(ctx.docs.coverLetterPdfPath)) {
        if (!coverUploaded) {
          await page.locator(field.selector).first().setInputFiles(ctx.docs.coverLetterPdfPath);
          filledFields[field.key] = path.basename(ctx.docs.coverLetterPdfPath);
          coverUploaded = true;
        }
      } else if (ctx.docs.resumePdfPath && fs.existsSync(ctx.docs.resumePdfPath)) {
        if (!resumeUploaded || meta.includes('resume') || meta.includes('cv')) {
          await page.locator(field.selector).first().setInputFiles(ctx.docs.resumePdfPath);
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
      await page.locator(field.selector).first().fill(ctx.docs.coverLetterText);
      filledFields[field.key] = `Cover letter (${ctx.docs.coverLetterText.length} chars)`;
      continue;
    }

    // Handle checkboxes
    if (field.inputType === 'checkbox') {
      if (meta.includes('consent') || meta.includes('terms') || meta.includes('privacy')) {
        await page.locator(field.selector).first().check();
        filledFields[field.key] = 'checked';
      }
      continue;
    }

    // Handle radio buttons grouped by name later or simple check
    if (field.inputType === 'radio') {
      continue;
    }

    const questionText = field.label || field.placeholder || field.name || field.id;
    if (!questionText) continue;

    // Resolve via Answer Bank -> Legal Guard -> Profile -> LLM -> Needs Human
    const resolution = await resolveScreeningQuestion({
      questionId: field.id || field.name || questionText,
      question: questionText,
      fieldType: field.tagName === 'select' ? 'select' : 'text',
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
    });

    if (resolution.resolved && resolution.answer !== undefined) {
      const locator = page.locator(field.selector).first();
      if (field.tagName === 'select') {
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
        await locator.fill(resolution.answer);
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

  return {};
}

export async function clickButtonMatching(
  page: Page,
  patterns: RegExp[]
): Promise<string | null> {
  for (const regex of patterns) {
    const clickedText = await page.evaluate((src) => {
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
      await page.waitForTimeout(150);
      return clickedText;
    }
  }
  return null;
}

export async function hasButtonMatching(page: Page, patterns: RegExp[]): Promise<string | null> {
  for (const regex of patterns) {
    const label = await page.evaluate((src) => {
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
