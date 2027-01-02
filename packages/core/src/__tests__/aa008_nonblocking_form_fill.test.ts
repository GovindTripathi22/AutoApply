import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clickButtonMatching,
  fillDiscoveredFields,
  normalizeFieldAnswerForInputType,
  resolveFormFrame,
  waitForSpaFormReady,
  withPersistentApplyPage,
} from '../apply/playwrightRunner';
import type { ApplyStrategyContext } from '../apply/types';

const FIXTURES_DIR = path.resolve(__dirname, 'fixtures', 'forms');

let server: http.Server;
let baseUrl = '';
let tempDir = '';
let resumePath = '';
let profileDir = '';

function createContext(overrides?: {
  phone?: string;
  location?: string;
  humanAnswers?: Record<string, string>;
}): ApplyStrategyContext {
  return {
    queueItemId: 800,
    job: {
      id: 800,
      title: 'Senior Backend Engineer',
      company: 'Acme Corp',
      location: 'San Francisco, CA',
      remoteType: 'remote',
      url: `${baseUrl}/optional_failure.html`,
      applyUrl: `${baseUrl}/optional_failure.html`,
      source: 'greenhouse',
      description: 'Build reliable distributed services.',
      status: 'eligible',
    } as unknown as ApplyStrategyContext['job'],
    sourceKey: 'greenhouse',
    mode: 'auto',
    dryRun: false,
    docs: {
      id: 1,
      jobId: 800,
      resumePdfPath: resumePath,
      coverLetterPdfPath: '',
      coverLetterText: 'Excited to apply for the Senior Backend Engineer role.',
    } as unknown as ApplyStrategyContext['docs'],
    profile: {
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: overrides?.phone ?? '(415) 555-2671',
      location: overrides?.location ?? 'San Francisco, CA, United States',
      linkedinUrl: 'https://linkedin.com/in/adalovelace',
      githubUrl: 'https://github.com/adalovelace',
      portfolioUrl: 'https://ada.dev',
      experience: [],
      education: [],
      certifications: [],
      achievements: [],
      languages: [],
      preferences: {
        expectedCtc: '$185,000 USD',
        noticePeriod: '2 weeks',
        workAuthorization: 'Authorized to work in the US',
      },
    } as unknown as ApplyStrategyContext['profile'],
    skills: [],
    projects: [],
    humanAnswers: overrides?.humanAnswers ?? {},
    approvedFinalSubmit: true,
    screenshotsDir: path.join(tempDir, 'screenshots'),
    deps: {
      db: {} as ApplyStrategyContext['deps']['db'],
      settingsStore: {
        getSettings: () => ({
          activeProvider: 'ollama',
          ollamaBaseUrl: 'http://127.0.0.1:11434',
        }),
      } as unknown as ApplyStrategyContext['deps']['settingsStore'],
      profileVault: {
        listAnswerBank: () => [],
        findAnswerBankMatch: () => null,
      } as unknown as ApplyStrategyContext['deps']['profileVault'],
      rateLimiter: {} as ApplyStrategyContext['deps']['rateLimiter'],
      screenshotsDir: path.join(tempDir, 'screenshots'),
    },
  };
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa008-forms-'));
  resumePath = path.join(tempDir, 'resume.pdf');
  profileDir = path.join(tempDir, 'pw-profile');
  fs.writeFileSync(resumePath, '%PDF-1.4\n%AA008\n');

  server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0].replace(/^\/+/, '');
    const filePath = path.join(FIXTURES_DIR, reqPath);
    if (!filePath.startsWith(FIXTURES_DIR) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(filePath, 'utf8'));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (addr && typeof addr === 'object') {
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe('AA-008: Non-blocking field fill with required/optional split', () => {
  it('optional_field_failure_does_not_block_submit', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/optional_failure.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext(),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      // Optional broken field logged cleanly without blocking
      expect(result.pendingQuestion).toBeUndefined();
      expect(result.reasonCode).toBeUndefined();
      expect(
        result.fieldsFailed.some(
          (f) => !f.required && f.reasonCode === 'form_field_optional_unfilled'
        )
      ).toBe(true);

      // Required fields succeeded
      expect(await page.locator('#full_name').inputValue()).toBe('Ada Lovelace');
      expect(await page.locator('#email').inputValue()).toBe('ada@example.com');

      // Proceed to submit succeeds
      const clicked = await clickButtonMatching(target, [/submit application/i]);
      expect(clicked).toMatch(/submit application/i);
      const bannerVisible = await page.locator('#submitted-banner').isVisible();
      expect(bannerVisible).toBe(true);
    });
  }, 30_000);

  it('required_field_failure_blocks_with_labels', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/required_failure.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext(),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      // Non-blocking pass: even though the first two required fields failed, Email & Full Name AFTER them were still filled!
      expect(await page.locator('#email').inputValue()).toBe('ada@example.com');
      expect(await page.locator('#full_name').inputValue()).toBe('Ada Lovelace');

      // Blocks after full pass with exact missing required field labels and reasonCode
      expect(result.reasonCode).toBe('form_field_required_unfilled');
      expect(result.pendingQuestion).toBeDefined();
      const failedRequiredLabels = result.fieldsFailed
        .filter((f) => f.required)
        .map((f) => f.label);
      expect(failedRequiredLabels).toContain('Security Clearance Number');
      expect(failedRequiredLabels).toContain('Badge Verification Code');
      expect(result.pendingQuestion?.reason).toContain('Security Clearance Number');
      expect(result.pendingQuestion?.reason).toContain('Badge Verification Code');
    });
  }, 30_000);

  it('react_hook_form_input_accepts_dom_tier_fill', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/react_hook_form.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext(),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      expect(result.pendingQuestion).toBeUndefined();
      expect(await page.locator('#rhf_name').inputValue()).toBe('Ada Lovelace');
      // Verify React Hook Form input & change listeners fired via native value setter tier
      expect(await page.locator('#rhf-state').textContent()).toBe('Ada Lovelace');
      expect(await page.locator('#rhf-state').getAttribute('data-changed')).toBe('true');
    });
  }, 30_000);

  it('headless_ui_combobox_selects_option', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/headless_combobox.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext({
          humanAnswers: { Country: 'United States' },
        }),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      expect(result.pendingQuestion).toBeUndefined();
      expect(await page.locator('#selected-country').textContent()).toBe('United States');
      expect((await page.locator('#country-trigger').textContent())?.trim()).toBe('United States');
    });
  }, 30_000);

  it('checkbox_verification_retries_before_failing', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/async_checkbox.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext(),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      expect(result.pendingQuestion).toBeUndefined();
      expect(await page.locator('#privacy_consent').isChecked()).toBe(true);
      expect(Object.values(filledFields)).toContain('checked');
    });
  }, 30_000);

  it('slow_spa_form_discovered_within_twelve_seconds', async () => {
    await withPersistentApplyPage(profileDir, async (page) => {
      const startMs = Date.now();
      await page.goto(`${baseUrl}/slow_spa.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const elapsedMs = Date.now() - startMs;

      expect(elapsedMs).toBeLessThan(12_000);
      const { fields } = await resolveFormFrame(page);
      const labels = fields.map((f) => f.label);
      expect(labels).toContain('Full Name');
      expect(labels).toContain('Email');
      expect(labels).toContain('Phone');
      expect(labels).toContain('Expected Salary');
    });
  }, 30_000);

  it('phone_normalised_to_e164_before_fill', async () => {
    // Pure unit assertions for phone E.164, date formatting, and numeric currency stripping
    expect(
      normalizeFieldAnswerForInputType('(415) 555-2671', 'tel', {
        label: 'Phone',
        profileLocation: 'San Francisco, CA',
      })
    ).toBe('+14155552671');

    expect(
      normalizeFieldAnswerForInputType('98765 43210', 'tel', {
        label: 'Mobile Number',
        profileLocation: 'Bengaluru, India',
      })
    ).toBe('+919876543210');

    expect(
      normalizeFieldAnswerForInputType('2026-05-15', 'text', {
        placeholder: 'MM/DD/YYYY',
      })
    ).toBe('05/15/2026');

    expect(
      normalizeFieldAnswerForInputType('$185,000 USD', 'text', {
        inputMode: 'numeric',
      })
    ).toBe('185000');

    // Real Playwright browser fill verification on slow_spa.html (<input type="tel"> & inputmode="numeric")
    await withPersistentApplyPage(profileDir, async (page) => {
      await page.goto(`${baseUrl}/slow_spa.html`, { waitUntil: 'domcontentloaded' });
      await waitForSpaFormReady(page);
      const { target, fields } = await resolveFormFrame(page);

      const filledFields: Record<string, string> = {};
      const result = await fillDiscoveredFields({
        page: target,
        ctx: createContext({
          phone: '(415) 555-2671',
          location: 'San Francisco, CA',
          humanAnswers: { 'Expected Salary': '$185,000 USD' },
        }),
        fields,
        filledFields,
        answeredQuestions: [],
      });

      expect(result.pendingQuestion).toBeUndefined();
      expect(await page.locator('#spa_phone').inputValue()).toBe('+14155552671');
      expect(await page.locator('#spa_salary').inputValue()).toBe('185000');
    });
  }, 30_000);
});
