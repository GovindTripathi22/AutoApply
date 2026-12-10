import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectChromiumAvailability,
  setChromiumProviderForTests,
} from '@autoapply/connectors';
import {
  extractVisibleFormFields,
  fillDiscoveredFields,
  type DiscoveredFormField,
  type PlaywrightTarget,
} from '../apply/playwrightRunner';
import type { ApplyStrategyContext } from '../apply/types';

function createTempResumeFile(): { dir: string; resumePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-runner-test-'));
  const resumePath = path.join(dir, 'resume.pdf');
  fs.writeFileSync(resumePath, '%PDF-1.4 test');
  return { dir, resumePath };
}

function createFakeContext(resumePdfPath: string): ApplyStrategyContext {
  return {
    queueItemId: 1,
    job: {
      id: 1,
      title: 'Software Engineer',
      company: 'Acme Labs',
      location: 'Remote',
      remoteType: 'remote',
      url: 'https://example.com/jobs/1',
      applyUrl: 'https://example.com/jobs/1/apply',
      source: 'greenhouse',
      externalId: 'ext-1',
      description: 'Build TypeScript backends.',
      requirementsJson: '[]',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      postedAt: null,
      discoveredAt: new Date().toISOString(),
      status: 'active',
    } as unknown as ApplyStrategyContext['job'],
    sourceKey: 'greenhouse',
    mode: 'auto',
    dryRun: false,
    docs: {
      id: 1,
      jobId: 1,
      resumePdfPath,
      coverLetterPdfPath: '',
      coverLetterText: 'Dear hiring team, I am excited about this role.',
    } as unknown as ApplyStrategyContext['docs'],
    profile: {
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1 555-0100',
      location: 'San Francisco, CA',
      linkedinUrl: 'https://linkedin.com/in/ada',
      githubUrl: 'https://github.com/ada',
      portfolioUrl: 'https://ada.dev',
    } as unknown as ApplyStrategyContext['profile'],
    skills: [],
    projects: [],
    humanAnswers: {},
    approvedFinalSubmit: false,
    screenshotsDir: os.tmpdir(),
    deps: {
      db: {} as ApplyStrategyContext['deps']['db'],
      settingsStore: {
        getSettings: () => ({ activeProvider: 'gemini', ollamaBaseUrl: 'http://localhost:11434' }),
      } as unknown as ApplyStrategyContext['deps']['settingsStore'],
      profileVault: {
        listAnswerBank: () => [],
        findAnswerBankMatch: () => null,
      } as unknown as ApplyStrategyContext['deps']['profileVault'],
      rateLimiter: {} as ApplyStrategyContext['deps']['rateLimiter'],
      screenshotsDir: os.tmpdir(),
    },
  };
}

function createMockTarget(behavior: {
  setInputFiles?: () => Promise<void>;
  fill?: () => Promise<void>;
  check?: () => Promise<void>;
  click?: () => Promise<void>;
  fileCount?: number;
  inputValue?: string;
  checked?: boolean;
}): PlaywrightTarget {
  const locator = {
    first: () => ({
      setInputFiles: behavior.setInputFiles ?? (async () => {}),
      fill: behavior.fill ?? (async () => {}),
      check: behavior.check ?? (async () => {}),
      click: behavior.click ?? (async () => {}),
      press: async () => {},
      evaluate: async () => 'input',
    }),
  };

  return {
    locator: () => locator,
    evaluate: async (fn: (...args: unknown[]) => unknown) => {
      const fnSrc = fn.toString();
      if (fnSrc.includes('files?.length')) return behavior.fileCount ?? 0;
      if (fnSrc.includes('aria-checked')) return behavior.checked ?? false;
      if (fnSrc.includes('el?.value')) return behavior.inputValue ?? '';
      return null;
    },
  } as unknown as PlaywrightTarget;
}

describe('playwrightRunner DOM verification and failure handling', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    setChromiumProviderForTests(null);
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns needs_human pendingQuestion when resume upload fails or file count stays 0', async () => {
    const { dir, resumePath } = createTempResumeFile();
    tempDirs.push(dir);
    const ctx = createFakeContext(resumePath);
    const filledFields: Record<string, string> = {};
    const fields: DiscoveredFormField[] = [
      {
        key: 'resume',
        selector: 'input[type="file"]',
        tagName: 'input',
        inputType: 'file',
        label: 'Resume / CV',
        name: 'resume',
        id: 'resume',
        placeholder: '',
        required: true,
        value: '',
      },
    ];

    const page = createMockTarget({
      setInputFiles: async () => {
        throw new Error('input is detached');
      },
      fileCount: 0,
    });

    const result = await fillDiscoveredFields({
      page,
      ctx,
      fields,
      filledFields,
      answeredQuestions: [],
    });

    expect(result.pendingQuestion).toBeDefined();
    expect(result.pendingQuestion?.reason).toMatch(/resume upload failed/i);
    expect(filledFields.resume).toBeUndefined();
  });

  it('records resume upload only when files.length > 0 is verified', async () => {
    const { dir, resumePath } = createTempResumeFile();
    tempDirs.push(dir);
    const ctx = createFakeContext(resumePath);
    const filledFields: Record<string, string> = {};
    const fields: DiscoveredFormField[] = [
      {
        key: 'resume',
        selector: 'input[type="file"]',
        tagName: 'input',
        inputType: 'file',
        label: 'Resume',
        name: 'resume',
        id: 'resume',
        placeholder: '',
        required: true,
        value: '',
      },
    ];

    const page = createMockTarget({ fileCount: 1 });
    const result = await fillDiscoveredFields({
      page,
      ctx,
      fields,
      filledFields,
      answeredQuestions: [],
    });

    expect(result.pendingQuestion).toBeUndefined();
    expect(filledFields.resume).toBe('resume.pdf');
  });

  it('returns needs_human when a required text input fails to fill or stays empty', async () => {
    const { dir, resumePath } = createTempResumeFile();
    tempDirs.push(dir);
    const ctx = createFakeContext(resumePath);
    const filledFields: Record<string, string> = {};
    const fields: DiscoveredFormField[] = [
      {
        key: 'email',
        selector: '#email',
        tagName: 'input',
        inputType: 'email',
        label: 'Email',
        name: 'email',
        id: 'email',
        placeholder: '',
        required: true,
        value: '',
      },
    ];

    const page = createMockTarget({
      fill: async () => {
        throw new Error('element is disabled');
      },
      inputValue: '',
    });

    const result = await fillDiscoveredFields({
      page,
      ctx,
      fields,
      filledFields,
      answeredQuestions: [],
    });

    expect(result.pendingQuestion).toBeDefined();
    expect(result.pendingQuestion?.question).toBe('Email');
    expect(filledFields.email).toBeUndefined();
  });

  it('skips optional text field cleanly on fill error without recording it as filled', async () => {
    const { dir, resumePath } = createTempResumeFile();
    tempDirs.push(dir);
    const ctx = createFakeContext(resumePath);
    const filledFields: Record<string, string> = {};
    const fields: DiscoveredFormField[] = [
      {
        key: 'portfolio',
        selector: '#portfolio',
        tagName: 'input',
        inputType: 'url',
        label: 'Portfolio URL',
        name: 'portfolio',
        id: 'portfolio',
        placeholder: '',
        required: false,
        value: '',
      },
    ];

    const page = createMockTarget({
      fill: async () => {
        throw new Error('readonly optional field');
      },
      inputValue: '',
    });

    const result = await fillDiscoveredFields({
      page,
      ctx,
      fields,
      filledFields,
      answeredQuestions: [],
    });

    expect(result.pendingQuestion).toBeUndefined();
    expect(filledFields.portfolio).toBeUndefined();
  });

  it('returns needs_human when a required consent checkbox stays unchecked', async () => {
    const { dir, resumePath } = createTempResumeFile();
    tempDirs.push(dir);
    const ctx = createFakeContext(resumePath);
    const filledFields: Record<string, string> = {};
    const fields: DiscoveredFormField[] = [
      {
        key: 'privacy_consent',
        selector: '#privacy',
        tagName: 'input',
        inputType: 'checkbox',
        label: 'I agree to the Privacy Policy',
        name: 'privacy_consent',
        id: 'privacy',
        placeholder: '',
        required: true,
        value: '',
      },
    ];

    const page = createMockTarget({ checked: false });
    const result = await fillDiscoveredFields({
      page,
      ctx,
      fields,
      filledFields,
      answeredQuestions: [],
    });

    expect(result.pendingQuestion).toBeDefined();
    expect(result.pendingQuestion?.fieldType).toBe('legal');
    expect(filledFields.privacy_consent).toBeUndefined();
  });

  it('detectChromiumAvailability detects Chrome-only environments accurately as channel chrome', async () => {
    setChromiumProviderForTests(async () => ({
      executablePath: () => '/nonexistent/bundled/chromium',
      launch: async () => {
        throw new Error('not launched');
      },
      launchPersistentContext: async () => {
        throw new Error('not launched');
      },
    }));

    const res = await detectChromiumAvailability({
      existsFn: (p) => p === '/opt/google/chrome/chrome',
      envPath: '',
    });

    expect(res.available).toBe(true);
    expect(res.channel).toBe('chrome');
    expect(res.executablePath).toBe('/opt/google/chrome/chrome');
  });

  it('detectChromiumAvailability discovers Chrome on PATH when not in hardcoded paths', async () => {
    setChromiumProviderForTests(async () => ({
      executablePath: () => '/nonexistent/bundled/chromium',
      launch: async () => {
        throw new Error('not launched');
      },
      launchPersistentContext: async () => {
        throw new Error('not launched');
      },
    }));

    const res = await detectChromiumAvailability({
      existsFn: (p) => p === '/custom/bin/google-chrome',
      envPath: '/custom/bin',
    });

    expect(res.available).toBe(true);
    expect(res.channel).toBe('chrome');
    expect(res.executablePath).toBe('/custom/bin/google-chrome');
  });

  it('extractVisibleFormFields callback contains no __name helper or nested named function declarations', () => {
    const serialized = extractVisibleFormFields.toString();
    const evalStart = serialized.indexOf('.evaluate(');
    expect(evalStart).toBeGreaterThan(-1);
    const evalBody = serialized.slice(evalStart);
    expect(evalBody).not.toMatch(/__name\s*\(/);
    expect(evalBody).not.toMatch(/\bconst\s+[a-zA-Z0-9_$]+\s*=\s*\([^)]*\)\s*=>/);
    expect(evalBody).not.toMatch(/\bfunction\s+[a-zA-Z0-9_$]+\s*\(/);
  });
});
