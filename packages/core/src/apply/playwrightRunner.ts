import fs from 'fs';
import path from 'path';
import type { BrowserContext, Frame, Page } from 'playwright';
import type {
  ApplyAnsweredItem,
  ApplyPendingQuestion,
  ApplyStepScreenshot,
} from '@autoapply/shared';
import { launchPersistentBrowserContext } from '@autoapply/connectors';
import { browserPreviewRegistry } from '../admin/browserPreviewRegistry';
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
    await context.addInitScript('globalThis.__name = globalThis.__name || function(fn) { return fn; };');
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
  browserPreviewRegistry.recordScreenshotFile({
    imagePath,
    queueItemId: params.queueItemId,
    step: params.step,
    label: params.label,
    url: entry.url,
    timestamp: entry.timestamp,
    source: 'live_agent',
  });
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
    .catch((err) => {
      console.warn('[playwrightRunner] detectCaptchaOnPage evaluate failed:', err instanceof Error ? err.message : String(err));
      return { interactiveCaptcha: false, visibleText: '' };
    });

  if (inspection.interactiveCaptcha) {
    return 'CAPTCHA challenge';
  }
  const htmlTitle = await page.title().catch((err) => {
    console.warn('[playwrightRunner] page.title failed:', err instanceof Error ? err.message : String(err));
    return '';
  });
  return detectChallengeOrCaptcha(`${htmlTitle}\n${inspection.visibleText}`);
}

export async function waitForSpaFormReady(page: Page): Promise<void> {
  try {
    await page.waitForLoadState('networkidle', { timeout: 3500 });
  } catch {
    // SPAs with long-polling/analytics may never settle to networkidle; proceed after short paint pause
  }
  await new Promise((r) => setTimeout(r, 350));
}

export async function resolveFormFrame(
  page: Page
): Promise<{ target: PlaywrightTarget; fields: DiscoveredFormField[] }> {
  const mainFields = await extractVisibleFormFields(page.mainFrame()).catch((err) => {
    console.warn('[playwrightRunner] main frame field extraction failed:', err instanceof Error ? err.message : String(err));
    return [] as DiscoveredFormField[];
  });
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
    const fields = await extractVisibleFormFields(frame).catch((err) => {
      console.warn('[playwrightRunner] child frame field extraction failed:', err instanceof Error ? err.message : String(err));
      return [] as DiscoveredFormField[];
    });
    if (fields.length > bestFields.length) {
      bestTarget = frame;
      bestFields = fields;
      if (fields.length >= 3) break;
    }
  }

  return { target: bestTarget, fields: bestFields };
}

/**
 * Extracts visible form controls from a Playwright Page or Frame.
 * Keep the evaluated callback free of nested named functions (`function foo()` / `const foo = () =>`)
 * because tsx/esbuild injects module-level `__name(...)` helpers that do not exist in browser frames.
 */
export async function extractVisibleFormFields(target: PlaywrightTarget): Promise<DiscoveredFormField[]> {
  return target.evaluate(() => {
    const results: DiscoveredFormField[] = [];
    const elements = Array.from(document.querySelectorAll('input, select, textarea'));

    for (let idx = 0; idx < elements.length; idx++) {
      const el = elements[idx];
      const inputTypeCheck = (el.getAttribute('type') || '').toLowerCase();
      const allowFileHidden = inputTypeCheck === 'file';

      let visible = true;
      let curr: Element | null = allowFileHidden ? el.parentElement : el;
      while (curr) {
        const s = window.getComputedStyle(curr);
        if (s.display === 'none' || s.visibility === 'hidden') {
          visible = false;
          break;
        }
        curr = curr.parentElement;
      }
      if (visible && !allowFileHidden) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) visible = false;
      }
      if (!visible) continue;

      const rawTag = el.tagName.toLowerCase() as 'input' | 'select' | 'textarea';
      const inputType = (el.getAttribute('type') || (rawTag === 'select' ? 'select' : rawTag)).toLowerCase();
      if (inputType === 'hidden' || inputType === 'submit' || inputType === 'button') continue;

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
      label = label.replace(/\s+/g, ' ').replace(/\*+$/g, '').trim();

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
    }

    // Discover custom button-based comboboxes (e.g. button[role="combobox"] or button[aria-haspopup="listbox"])
    const customCombos = Array.from(
      document.querySelectorAll('button[role="combobox"], button[aria-haspopup="listbox"], div[role="combobox"]')
    );
    for (let cIdx = 0; cIdx < customCombos.length; cIdx++) {
      const el = customCombos[cIdx];
      let visible = true;
      let curr: Element | null = el;
      while (curr) {
        const s = window.getComputedStyle(curr);
        if (s.display === 'none' || s.visibility === 'hidden') {
          visible = false;
          break;
        }
        curr = curr.parentElement;
      }
      if (visible) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) visible = false;
      }
      if (!visible) continue;
      if (el.querySelector('input, select')) continue; // already captured via inner input

      const id = el.getAttribute('id') || '';
      const name = el.getAttribute('name') || '';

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
        label = (name || id || '').trim();
      }
      label = label.replace(/\s+/g, ' ').replace(/\*+$/g, '').trim();
      if (!label) continue;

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
    }

    // Discover Ashby / Lever / Modern ATS Yes/No button-group toggles
    const groupContainers = Array.from(
      document.querySelectorAll(
        '[class*="fieldEntry"], [class*="field-entry"], [class*="yesno"], [class*="boolean"], [role="group"], fieldset, .application-question, .form-group, .field'
      )
    );
    for (let gIdx = 0; gIdx < groupContainers.length; gIdx++) {
      const container = groupContainers[gIdx];
      let containerVisible = true;
      let curr: Element | null = container;
      while (curr) {
        const s = window.getComputedStyle(curr);
        if (s.display === 'none' || s.visibility === 'hidden') {
          containerVisible = false;
          break;
        }
        curr = curr.parentElement;
      }
      if (containerVisible) {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) containerVisible = false;
      }
      if (!containerVisible) continue;
      if (container.querySelector('input:not([type="hidden"]), select, textarea')) continue;

      const btns: Element[] = [];
      const rawBtns = Array.from(container.querySelectorAll('button'));
      for (let bIdx = 0; bIdx < rawBtns.length; bIdx++) {
        const b = rawBtns[bIdx];
        let bVisible = true;
        let bCurr: Element | null = b;
        while (bCurr) {
          const s = window.getComputedStyle(bCurr);
          if (s.display === 'none' || s.visibility === 'hidden') {
            bVisible = false;
            break;
          }
          bCurr = bCurr.parentElement;
        }
        if (bVisible) {
          const rect = b.getBoundingClientRect();
          if (rect.width <= 0 && rect.height <= 0) bVisible = false;
        }
        if (!bVisible) continue;
        const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length > 0 && t.length <= 24) btns.push(b);
      }
      if (btns.length < 2 || btns.length > 4) continue;

      const btnLabels = btns.map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim());
      const hasYesNo =
        btnLabels.some((t) => /^yes$/i.test(t)) && btnLabels.some((t) => /^no$/i.test(t));
      if (!hasYesNo) continue;

      const headingEl = container.querySelector('label, legend, h3, h4, p, [class*="label"], span');
      const question = (headingEl?.textContent || '').replace(/\s+/g, ' ').replace(/\*+$/g, '').trim();
      if (!question || question.length < 4 || /^(yes|no)$/i.test(question)) continue;

      const alreadySelected = btns.some(
        (b) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('data-selected') === 'true'
      );
      if (alreadySelected) continue;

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
    }

    return results;
  });
}

function isExecutionContextError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Execution context was destroyed|Cannot find context with specified id|Target closed|Frame was detached/i.test(
    msg
  );
}

export function normalizeFieldAnswerForInputType(answer: string, inputType: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return trimmed;
  const type = inputType.toLowerCase();

  if (type === 'date') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}$/.test(trimmed)) return `${trimmed}-01`;
    const yr = trimmed.match(/\b(20\d{2}|19\d{2})\b/)?.[1];
    if (yr) return `${yr}-05-01`;
  }
  if (type === 'month') {
    if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
    const yr = trimmed.match(/\b(20\d{2}|19\d{2})\b/)?.[1];
    if (yr) return `${yr}-05`;
  }
  if (type === 'number') {
    const cleanedNum = trimmed.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)?.[0];
    if (cleanedNum) return cleanedNum;
  }
  return trimmed;
}

interface UploadContainerSnapshot {
  text: string;
  removeCount: number;
}

async function captureUploadContainerSnapshot(
  target: PlaywrightTarget,
  selector: string
): Promise<UploadContainerSnapshot> {
  try {
    const snap = await target.evaluate((sel) => {
      const el = document.querySelector(sel);
      const container =
        el?.closest(
          '.field, .attach-or-paste, [class*="upload" i], [class*="file" i], [class*="dropzone" i], [class*="resume" i], [role="group"], fieldset'
        ) ??
        el?.parentElement?.parentElement ??
        document.body;
      const text = (container?.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      const removeCount = container
        ? Array.from(container.querySelectorAll('button, a')).filter((btn) =>
            /\b(remove|delete|replace|clear)\b/i.test(
              `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`
            )
          ).length
        : 0;
      return { text, removeCount };
    }, selector);
    if (snap && typeof snap === 'object' && typeof snap.text === 'string') {
      return snap;
    }
    return { text: '', removeCount: 0 };
  } catch {
    return { text: '', removeCount: 0 };
  }
}

async function verifyFileUploadAttached(
  target: PlaywrightTarget,
  selector: string,
  filePath: string,
  before: UploadContainerSnapshot
): Promise<boolean> {
  const baseName = path.basename(filePath).toLowerCase();
  const stem = baseName.replace(/\.[^.]+$/, '');
  const prevTextSafe = before?.text ?? '';
  const prevRemoveCountSafe = before?.removeCount ?? 0;

  // Poll briefly because React ATS uploaders (Greenhouse / Ashby / Lever) upload async to S3
  // and often clear input.value='' immediately while rendering the uploaded filename chip.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const attached = await target.evaluate(
        ({ sel, expectedFile, expectedStem, prevText, prevRemoveCount }) => {
          const el = document.querySelector(sel) as HTMLInputElement | null;
          if (el && (el.files?.length ?? 0) > 0) {
            return true;
          }
          const container =
            el?.closest(
              '.field, .attach-or-paste, [class*="upload" i], [class*="file" i], [class*="dropzone" i], [class*="resume" i], [role="group"], fieldset'
            ) ??
            el?.parentElement?.parentElement ??
            document.body;
          const containerText = (container?.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
          const bodyText = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

          // Uploaded filename appeared in the upload widget or page
          if (
            (expectedFile && (containerText.includes(expectedFile) || bodyText.includes(expectedFile))) ||
            (expectedStem.length >= 6 &&
              !prevText.includes(expectedStem) &&
              containerText.includes(expectedStem))
          ) {
            return true;
          }

          // Upload widget rendered a new Remove / Replace / Delete action or hidden S3/PDF token
          if (container) {
            const nextRemoveCount = Array.from(container.querySelectorAll('button, a')).filter((btn) =>
              /\b(remove|delete|replace|clear)\b/i.test(
                `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`
              )
            ).length;
            if (nextRemoveCount > prevRemoveCount) {
              return true;
            }
            const hiddenWithFile = Array.from(container.querySelectorAll('input[type="hidden"]')).some(
              (h) => {
                const v = ((h as HTMLInputElement).value ?? '').toLowerCase();
                return v.length > 6 && /(\.pdf|s3|amazonaws|storage|upload|blob|file)/i.test(v);
              }
            );
            if (hiddenWithFile) {
              return true;
            }
            if (
              !prevText.includes('.pdf') &&
              containerText.includes('.pdf') &&
              !/only\s+\.pdf|accepts?\s+.*\.pdf/i.test(containerText)
            ) {
              return true;
            }
          }
          return false;
        },
        {
          sel: selector,
          expectedFile: baseName,
          expectedStem: stem,
          prevText: prevTextSafe,
          prevRemoveCount: prevRemoveCountSafe,
        }
      );
      if (Boolean(attached)) return true;
    } catch (err) {
      console.warn('[playwrightRunner] verifyFileUploadAttached failed:', err instanceof Error ? err.message : String(err));
      return false;
    }
    if (attempt < 4) {
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  return false;
}

async function verifyInputValue(target: PlaywrightTarget, selector: string): Promise<string> {
  try {
    return await target.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement | null;
      return (el?.value ?? '').trim();
    }, selector);
  } catch (err) {
    console.warn('[playwrightRunner] verifyInputValue failed:', err instanceof Error ? err.message : String(err));
    return '';
  }
}

async function resilientDomFill(
  target: PlaywrightTarget,
  field: DiscoveredFormField,
  value: string
): Promise<string | null> {
  try {
    return await target.evaluate(
      ({ sel, fieldId, fieldName, fieldLabel, fieldPlaceholder, fieldType, val }) => {
        let el = document.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement | null;
        if (!el && fieldId) {
          el = document.getElementById(fieldId) as HTMLInputElement | HTMLTextAreaElement | null;
        }
        if (!el && fieldName) {
          el = document.querySelector(
            `input[name="${CSS.escape(fieldName)}"], textarea[name="${CSS.escape(fieldName)}"]`
          ) as HTMLInputElement | HTMLTextAreaElement | null;
        }
        if (!el) {
          const lowerLabel = (fieldLabel || '').trim().toLowerCase();
          const lowerPh = (fieldPlaceholder || '').trim().toLowerCase();
          const candidates = Array.from(
            document.querySelectorAll(
              'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea'
            )
          ) as Array<HTMLInputElement | HTMLTextAreaElement>;
          for (let i = 0; i < candidates.length; i++) {
            const cand = candidates[i];
            const aria = (cand.getAttribute('aria-label') || '').trim().toLowerCase();
            const ph = (cand.getAttribute('placeholder') || '').trim().toLowerCase();
            const id = cand.getAttribute('id') || '';
            const explicitLbl = id
              ? (document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent || '')
                  .replace(/\s+/g, ' ')
                  .replace(/\*+$/g, '')
                  .trim()
                  .toLowerCase()
              : '';
            const wrappedLbl = (cand.closest('label')?.textContent || '')
              .replace(/\s+/g, ' ')
              .replace(/\*+$/g, '')
              .trim()
              .toLowerCase();
            const groupLbl = (
              cand
                .closest(
                  '[role="group"], .field, .form-group, .application-question, fieldset, [class*="fieldEntry"], [class*="field-entry"]'
                )
                ?.querySelector('label, legend, [class*="label"]')?.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .replace(/\*+$/g, '')
              .trim()
              .toLowerCase();
            if (
              (lowerLabel &&
                (explicitLbl === lowerLabel ||
                  wrappedLbl === lowerLabel ||
                  aria === lowerLabel ||
                  groupLbl === lowerLabel ||
                  (lowerLabel.length >= 4 &&
                    (explicitLbl.includes(lowerLabel) || groupLbl.includes(lowerLabel))))) ||
              (lowerPh && ph === lowerPh) ||
              (fieldType === 'tel' && (cand.getAttribute('type') || '').toLowerCase() === 'tel')
            ) {
              el = cand;
              break;
            }
          }
        }

        if (!el || el.disabled || el.readOnly) return null;

        const proto =
          el.tagName.toLowerCase() === 'textarea'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        el.focus();
        if (descriptor?.set) {
          descriptor.set.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        const finalVal = (el.value ?? '').trim();
        return finalVal.length > 0 ? finalVal : null;
      },
      {
        sel: field.selector,
        fieldId: field.id,
        fieldName: field.name,
        fieldLabel: field.label,
        fieldPlaceholder: field.placeholder,
        fieldType: field.inputType,
        val: value,
      }
    );
  } catch {
    return null;
  }
}

async function verifyCheckboxOrRadioChecked(target: PlaywrightTarget, selector: string): Promise<boolean> {
  try {
    return await target.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLInputElement | null;
      if (!el) return false;
      return Boolean(el.checked || el.getAttribute('aria-checked') === 'true');
    }, selector);
  } catch (err) {
    console.warn('[playwrightRunner] verifyCheckboxOrRadioChecked failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

async function fillCustomCombobox(
  target: PlaywrightTarget,
  selector: string,
  answer: string,
  logger?: { warn: (scope: string, msg: string, meta?: Record<string, unknown>) => unknown }
): Promise<string | null> {
  const locator = target.locator(selector).first();
  try {
    await locator.click({ timeout: 4000 });
  } catch (err) {
    logger?.warn('playwright-runner', 'Combobox click failed', { selector, error: err instanceof Error ? err.message : String(err) });
    return null;
  }

  let tagName = '';
  try {
    tagName = await locator.evaluate((el) => el.tagName.toLowerCase());
  } catch (err) {
    logger?.warn('playwright-runner', 'Combobox tag lookup failed', { selector, error: err instanceof Error ? err.message : String(err) });
  }

  if (tagName === 'input') {
    try {
      await locator.fill(answer, { timeout: 4000 });
    } catch (err) {
      logger?.warn('playwright-runner', 'Combobox input fill failed', { selector, error: err instanceof Error ? err.message : String(err) });
    }
  }
  await new Promise((r) => setTimeout(r, 250));

  let picked: string | null = null;
  try {
    picked = await target.evaluate((wanted) => {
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
    }, answer);
  } catch (err) {
    logger?.warn('playwright-runner', 'Combobox option selection evaluate failed', {
      selector,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (picked) {
    return picked;
  }

  if (tagName === 'input') {
    try {
      await locator.press('Enter');
      const verifiedValue = await verifyInputValue(target, selector);
      if (verifiedValue.length > 0) {
        return verifiedValue;
      }
    } catch (err) {
      logger?.warn('playwright-runner', 'Combobox Enter press failed', { selector, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Close any open dropdown menu so it does not cover the next form input (e.g. Phone right below Country)
  try {
    await locator.press('Escape');
  } catch {
    // Ignore escape errors on closed popovers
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
  const logger = ctx.deps.logger;
  const autoMode = ctx.mode === 'auto';

  let resumeUploaded = false;
  let coverUploaded = false;

  for (const field of fields) {
    const meta = `${field.label} ${field.name} ${field.id} ${field.placeholder}`.toLowerCase();

    // Handle file inputs (resume & cover letter) — supports both standard inputs & React SPA S3 uploaders
    if (field.inputType === 'file') {
      const isCoverField = meta.includes('cover') || meta.includes('letter');
      if (
        isCoverField &&
        ctx.docs.coverLetterPdfPath &&
        fs.existsSync(ctx.docs.coverLetterPdfPath)
      ) {
        if (!coverUploaded) {
          let uploadError: string | null = null;
          const beforeSnap = await captureUploadContainerSnapshot(page, field.selector);
          try {
            await page.locator(field.selector).first().setInputFiles(ctx.docs.coverLetterPdfPath);
          } catch (err) {
            uploadError = err instanceof Error ? err.message : String(err);
            logger?.warn('playwright-runner', 'Cover letter upload failed', { field: field.key, error: uploadError });
          }
          const attached = uploadError
            ? false
            : await verifyFileUploadAttached(page, field.selector, ctx.docs.coverLetterPdfPath, beforeSnap);
          if (attached) {
            filledFields[field.key] = path.basename(ctx.docs.coverLetterPdfPath);
            coverUploaded = true;
          } else if (field.required) {
            return {
              pendingQuestion: {
                id: field.id || field.key || 'cover_letter_upload',
                question: field.label || 'Cover Letter upload',
                fieldType: 'text',
                reason: `Required cover letter upload could not be verified (${uploadError ?? 'file input remained empty'}). Please upload manually.`,
              },
            };
          } else {
            logger?.warn('playwright-runner', 'Optional cover letter upload did not attach; skipping field', { field: field.key });
          }
        }
      } else if (!isCoverField && ctx.docs.resumePdfPath && fs.existsSync(ctx.docs.resumePdfPath)) {
        if (!resumeUploaded || meta.includes('resume') || meta.includes('cv')) {
          let uploadError: string | null = null;
          const beforeSnap = await captureUploadContainerSnapshot(page, field.selector);
          try {
            await page.locator(field.selector).first().setInputFiles(ctx.docs.resumePdfPath);
          } catch (err) {
            uploadError = err instanceof Error ? err.message : String(err);
            logger?.warn('playwright-runner', 'Resume upload failed', { field: field.key, error: uploadError });
          }
          const attached = uploadError
            ? false
            : await verifyFileUploadAttached(page, field.selector, ctx.docs.resumePdfPath, beforeSnap);
          if (attached) {
            filledFields[field.key] = path.basename(ctx.docs.resumePdfPath);
            resumeUploaded = true;
          } else {
            // Never proceed to submit an application if the resume failed to attach.
            return {
              pendingQuestion: {
                id: field.id || field.key || 'resume_upload',
                question: field.label || 'Resume / CV upload',
                fieldType: 'text',
                reason: `Resume upload failed or could not be verified (${uploadError ?? 'file input remained empty'}). Please attach your resume manually before submitting.`,
              },
            };
          }
        }
      }
      continue;
    }

    // Handle cover letter textarea
    if (
      field.tagName === 'textarea' &&
      (meta.includes('cover letter') || meta.includes('cover_letter') || meta.includes('coverletter'))
    ) {
      let fillError: string | null = null;
      try {
        await page.locator(field.selector).first().fill(ctx.docs.coverLetterText, { timeout: 4000 });
      } catch (err) {
        fillError = err instanceof Error ? err.message : String(err);
        logger?.warn('playwright-runner', 'Cover letter textarea fill failed', { field: field.key, error: fillError });
      }
      const verifiedValue = fillError ? '' : await verifyInputValue(page, field.selector);
      if (verifiedValue.length > 0) {
        filledFields[field.key] = `Cover letter (${verifiedValue.length} chars)`;
      } else if (field.required) {
        return {
          pendingQuestion: {
            id: field.id || field.key || 'cover_letter_text',
            question: field.label || 'Cover Letter',
            fieldType: 'text',
            reason: `Required cover letter field could not be filled (${fillError ?? 'field remained empty'}). Please fill it manually.`,
          },
        };
      } else {
        logger?.warn('playwright-runner', 'Optional cover letter textarea remained empty; skipping field', { field: field.key });
      }
      continue;
    }

    // Handle checkboxes (consent / privacy / terms / acknowledge / required — skip marketing opt-ins)
    if (field.inputType === 'checkbox') {
      const isMarketing = /\b(newsletter|marketing|promotional|sms|text messages|job alerts|future opportunities|talent community)\b/i.test(meta);
      const isConsent = /\b(consent|terms|privacy|acknowledge|agree|gdpr|certify|confirm|policy|declaration|retain|data processing)\b/i.test(meta);
      if (!isMarketing && (isConsent || field.required)) {
        let checkError: string | null = null;
        try {
          await page.locator(field.selector).first().check({ timeout: 3000 });
        } catch (err) {
          checkError = err instanceof Error ? err.message : String(err);
          try {
            await page.locator(field.selector).first().click({ timeout: 3000 });
            checkError = null;
          } catch (clickErr) {
            checkError = clickErr instanceof Error ? clickErr.message : String(clickErr);
            logger?.warn('playwright-runner', 'Checkbox check/click failed', { field: field.key, error: checkError });
          }
        }
        const isChecked = await verifyCheckboxOrRadioChecked(page, field.selector);
        if (isChecked) {
          filledFields[field.key] = 'checked';
        } else {
          return {
            pendingQuestion: {
              id: field.id || field.key || 'consent_checkbox',
              question: field.label || field.name || 'Required consent checkbox',
              fieldType: 'legal',
              reason: `Consent or required checkbox could not be verified as checked (${checkError ?? 'checkbox remained unchecked'}). Please review and check it manually.`,
            },
          };
        }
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
        let clickedLabel: string | null = null;
        try {
          clickedLabel = await page.evaluate(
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
          );
        } catch (err) {
          logger?.warn('playwright-runner', 'Button group click failed', { field: field.key, error: err instanceof Error ? err.message : String(err) });
        }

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

        if (field.required) {
          return {
            pendingQuestion: {
              id: field.id || questionText,
              question: questionText,
              fieldType: 'radio',
              options: field.options,
              reason: `Could not select "${resolution.answer}" in required button group. Please choose an option manually.`,
            },
          };
        }
        continue;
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
      let verifiedFilledValue: string | null = null;
      let fillError: string | null = null;

      if (field.tagName === 'combobox') {
        verifiedFilledValue = await fillCustomCombobox(page, field.selector, resolution.answer, logger);
      } else if (field.tagName === 'select') {
        try {
          verifiedFilledValue = await page.evaluate(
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
                return el.value === opt.value ? (opt.textContent?.trim() || opt.value) : null;
              }
              return null;
            },
            { sel: field.selector, wanted: resolution.answer }
          );
        } catch (err) {
          fillError = err instanceof Error ? err.message : String(err);
          logger?.warn('playwright-runner', 'Select field update failed', { field: field.key, error: fillError });
        }
      } else {
        const formattedAnswer = normalizeFieldAnswerForInputType(resolution.answer, field.inputType);
        const locator = page.locator(field.selector).first();
        try {
          await locator.fill(formattedAnswer, { timeout: 4000 });
        } catch (err) {
          fillError = err instanceof Error ? err.message : String(err);
          logger?.warn('playwright-runner', 'Text field fill failed, attempting resilient DOM fallback', {
            field: field.key,
            error: fillError,
          });
        }
        if (!fillError) {
          const domValue = await verifyInputValue(page, field.selector);
          if (domValue.length > 0 || formattedAnswer.trim().length === 0) {
            verifiedFilledValue = domValue || formattedAnswer;
          }
        }
        // Fallback when React re-renders strip data-autoapply-idx or an overlay blocks Playwright fill
        if (verifiedFilledValue === null) {
          const domFallbackValue = await resilientDomFill(page, field, formattedAnswer);
          if (domFallbackValue !== null) {
            verifiedFilledValue = domFallbackValue;
            fillError = null;
          }
        }
      }

      if (verifiedFilledValue !== null) {
        filledFields[field.key] = verifiedFilledValue;
        if (!['profile'].includes(resolution.source ?? '') || isEeoDemographicQuestion(questionText)) {
          answeredQuestions.push({
            question: questionText,
            answer: verifiedFilledValue,
            source: resolution.source ?? 'profile',
            savedToAnswerBank: Boolean(resolution.savedToAnswerBank),
          });
        }
        continue;
      }

      // Fill failed or DOM verification showed empty/unmatched value
      if (field.required) {
        return {
          pendingQuestion: {
            id: field.id || field.name || questionText,
            question: questionText,
            fieldType: field.tagName === 'select' || field.tagName === 'combobox' ? 'select' : 'text',
            options: field.options,
            reason: `Required field "${questionText}" could not be filled or verified (${fillError ?? 'value did not stick in the form'}). Please complete it manually.`,
          },
        };
      }
      logger?.warn('playwright-runner', 'Optional field fill failed or could not be verified; skipping', {
        field: field.key,
        question: questionText,
        error: fillError ?? 'dom_mismatch',
      });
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
        let radioError: string | null = null;
        try {
          await page.locator(matched.selector).first().check({ timeout: 3000 });
        } catch (err) {
          radioError = err instanceof Error ? err.message : String(err);
          try {
            await page.locator(matched.selector).first().click({ timeout: 3000 });
            radioError = null;
          } catch (clickErr) {
            radioError = clickErr instanceof Error ? clickErr.message : String(clickErr);
            logger?.warn('playwright-runner', 'Radio button selection failed', { groupKey, selector: matched.selector, error: radioError });
          }
        }
        const isChecked = await verifyCheckboxOrRadioChecked(page, matched.selector);
        if (isChecked) {
          filledFields[questionText] = matched.label || resolution.answer;
          answeredQuestions.push({
            question: questionText,
            answer: matched.label || resolution.answer,
            source: resolution.source ?? 'profile',
            savedToAnswerBank: Boolean(resolution.savedToAnswerBank),
          });
          continue;
        }
        if (isRequired) {
          return {
            pendingQuestion: {
              id: groupKey,
              question: questionText,
              fieldType: 'radio',
              options: optionLabels,
              reason: `Required radio selection "${questionText}" could not be verified as checked (${radioError ?? 'radio remained unchecked'}). Please select it manually.`,
            },
          };
        }
        logger?.warn('playwright-runner', 'Optional radio selection could not be verified; skipping', { groupKey });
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
    let clickedText: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        clickedText = await target.evaluate((src) => {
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
        break;
      } catch (err) {
        if (attempt === 0 && isExecutionContextError(err)) {
          await new Promise((r) => setTimeout(r, 850));
          continue;
        }
        if (isExecutionContextError(err)) {
          return null;
        }
        throw err;
      }
    }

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
    let label: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        label = await target.evaluate((src) => {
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
        break;
      } catch (err) {
        if (attempt === 0 && isExecutionContextError(err)) {
          await new Promise((r) => setTimeout(r, 850));
          continue;
        }
        if (isExecutionContextError(err)) {
          return null;
        }
        throw err;
      }
    }
    if (label) return label;
  }
  return null;
}

