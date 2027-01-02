import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplyQueueItemRecord } from '@autoapply/shared';
import {
  ApplyEngineService,
  createCoreRuntime,
  type ApplyStrategy,
} from '../index';
import {
  evaluateSubmitOutcome,
  isLikelySubmitResponse,
  isTelemetryOrAnalyticsUrl,
} from '../apply/submitVerification';
import {
  applyQueueTable,
  documentVersionsTable,
  jobsTable,
} from '../db/schema';

const tempDirs: string[] = [];

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-reliability-'));
  tempDirs.push(dir);

  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'test.db'),
    logPath: path.join(dir, 'test.log'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  runtime.settingsStore.updateSettings({
    applyWorkHoursStart: 0,
    applyWorkHoursEnd: 24,
    maxExternalActionsPerMinute: 60,
    maxExternalActionsPerDay: 200,
    applyDryRun: false,
  });

  runtime.profileVault.saveProfile({
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+14155550199',
    location: 'San Francisco, CA',
    headline: 'Staff Software Engineer',
    summary: 'Distributed systems engineer.',
    linkedinUrl: 'https://linkedin.com/in/adalovelace',
    githubUrl: 'https://github.com/adalovelace',
    portfolioUrl: 'https://ada.dev',
    experience: [
      {
        id: 'exp-1',
        company: 'Analytical Systems',
        title: 'Staff Engineer',
        location: 'Remote',
        startDate: '2021-01',
        endDate: 'Present',
        current: true,
        bullets: ['Built distributed APIs in TypeScript and Node.js.'],
      },
    ],
    education: [
      {
        id: 'edu-1',
        school: 'University of London',
        degree: 'B.Sc.',
        field: 'Computer Science',
        startDate: '2016',
        endDate: '2020',
        gpa: '3.9',
      },
    ],
    certifications: [],
    achievements: [],
    languages: [],
    preferences: {
      targetRoles: ['Software Engineer'],
      targetLocations: ['Remote'],
      remoteOnly: false,
      minSalary: 150000,
      salaryCurrency: 'USD',
      workAuthorization: 'Authorized',
      requiresSponsorship: false,
      noticePeriodDays: 14,
      yearsOfExperience: 6,
      willingToRelocate: false,
    },
  });

  runtime.discoveryService.checkJobFreshness = async () => ({
    jobId: 0,
    status: 'eligible',
    httpStatus: 200,
    closed: false,
    message: 'Open fixture job',
  });

  const db = runtime.dbCtx.db;
  const nowIso = new Date().toISOString();
  const insertedJob = db
    .insert(jobsTable)
    .values({
      externalId: 'gh-reliability-1',
      source: 'greenhouse',
      title: 'Backend Engineer',
      company: 'Acme Cloud',
      location: 'Remote',
      remoteType: 'remote',
      url: 'https://boards.greenhouse.io/acme/jobs/101',
      description: 'TypeScript backend engineering role.',
      matchScore: 90,
      status: 'eligible',
      discoveredAt: nowIso,
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/101',
      applyMethod: 'external_form',
      applyEmail: '',
      hardFilterPassed: 1,
      rawJson: JSON.stringify({}),
    })
    .returning()
    .get();

  const resumePdfPath = path.join(dir, 'docs', 'resume.pdf');
  fs.mkdirSync(path.dirname(resumePdfPath), { recursive: true });
  fs.writeFileSync(resumePdfPath, '%PDF-1.4\n%stub\n');
  db.insert(documentVersionsTable)
    .values({
      jobId: insertedJob.id,
      versionNumber: 1,
      templateId: 'classic-ats',
      resumeJson: JSON.stringify({ fullName: 'Ada Lovelace', summary: 'Engineer' }),
      resumeHtml: '<html><body>Ada Lovelace</body></html>',
      resumeText: 'Ada Lovelace TypeScript Backend Engineer',
      resumePdfPath,
      coverLetterText: 'Dear Hiring Team, I am excited to apply.',
      coverLetterHtml: '<p>Dear Hiring Team</p>',
      coverLetterPdfPath: '',
      atsScore: 92,
      atsReportJson: JSON.stringify({ score: 92 }),
      truthfulnessJson: JSON.stringify({ passed: true, violations: [] }),
      iterationsRun: 1,
      approved: 1,
      editedManually: 0,
      createdAt: nowIso,
    })
    .run();

  return { dir, db, runtime, job: insertedJob };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('submitVerification helpers', () => {
  it('filters telemetry and analytics POST URLs while keeping real ATS submissions', () => {
    expect(isTelemetryOrAnalyticsUrl('https://www.google-analytics.com/g/collect?v=2')).toBe(true);
    expect(isTelemetryOrAnalyticsUrl('https://api.segment.io/v1/t')).toBe(true);
    expect(isTelemetryOrAnalyticsUrl('https://o123.ingest.sentry.io/api/456/envelope/')).toBe(true);
    expect(isTelemetryOrAnalyticsUrl('https://www.google.com/recaptcha/api2/reload')).toBe(true);
    expect(isTelemetryOrAnalyticsUrl('https://boards.greenhouse.io/acme/jobs/101/applications')).toBe(false);

    expect(isLikelySubmitResponse('POST', 200, 'https://api.segment.io/v1/t')).toBe(false);
    expect(isLikelySubmitResponse('GET', 200, 'https://boards.greenhouse.io/acme/jobs/101/applications')).toBe(false);
    expect(isLikelySubmitResponse('POST', 500, 'https://boards.greenhouse.io/acme/jobs/101/applications')).toBe(false);
    expect(isLikelySubmitResponse('POST', 201, 'https://boards.greenhouse.io/acme/jobs/101/applications')).toBe(true);
  });

  it('evaluates validation errors, ambiguous submits, challenges, and genuine confirmations honestly', () => {
    const validationErr = evaluateSubmitOutcome({
      preSubmitUrl: 'https://example.com/apply',
      currentUrl: 'https://example.com/apply',
      bodyText: 'Apply for Backend Engineer',
      invalidCount: 1,
      alertTexts: ['Phone number is required'],
      observedSubmitPostOk: true,
      submitStillPresent: true,
    });
    expect(validationErr.status).toBe('needs_human');
    expect(validationErr.hasValidationError).toBe(true);
    expect(validationErr.reason).toContain('Phone number is required');

    const unconfirmed = evaluateSubmitOutcome({
      preSubmitUrl: 'https://example.com/apply',
      currentUrl: 'https://example.com/apply',
      bodyText: 'Apply for Backend Engineer',
      invalidCount: 0,
      alertTexts: [],
      observedSubmitPostOk: false,
      submitStillPresent: true,
    });
    expect(unconfirmed.status).toBe('needs_human');
    expect(unconfirmed.confirmed).toBe(false);

    const challenged = evaluateSubmitOutcome({
      preSubmitUrl: 'https://example.com/apply',
      currentUrl: 'https://example.com/apply',
      bodyText: 'Verify you are human',
      invalidCount: 0,
      alertTexts: [],
      observedSubmitPostOk: false,
      submitStillPresent: true,
      postChallenge: 'CAPTCHA',
    });
    expect(challenged.status).toBe('needs_human');
    expect(challenged.reason).toContain('CAPTCHA');

    const confirmedByText = evaluateSubmitOutcome({
      preSubmitUrl: 'https://example.com/apply',
      currentUrl: 'https://example.com/apply',
      bodyText: 'Thank you for applying! Your application has been received.',
      invalidCount: 0,
      alertTexts: [],
      observedSubmitPostOk: false,
      submitStillPresent: false,
    });
    expect(confirmedByText.status).toBe('success');
    expect(confirmedByText.confirmed).toBe(true);

    const confirmedByPostAndRemoval = evaluateSubmitOutcome({
      preSubmitUrl: 'https://example.com/apply',
      currentUrl: 'https://example.com/apply',
      bodyText: 'Processing complete',
      invalidCount: 0,
      alertTexts: [],
      observedSubmitPostOk: true,
      submitStillPresent: false,
    });
    expect(confirmedByPostAndRemoval.status).toBe('success');
    expect(confirmedByPostAndRemoval.confirmed).toBe(true);
  });
});

describe('ApplyEngineService autonomous reliability fixes', () => {
  it('preserves real needs_human ATS validation reasons instead of cancelling with fake sign-in copy', async () => {
    const { dir, db, runtime, job } = createFixture();
    try {
      const validationStrategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Mock ATS validation failure',
        canHandle: () => true,
        apply: async () => ({
          status: 'needs_human',
          strategyId: 'ats_hosted_form',
          message: 'ATS form showed validation errors after submit: Phone number is required',
          screenshots: [],
          answeredQuestions: [],
          filledFields: { email: 'ada@example.com' },
          requiresFinalReview: true,
          humanPrompt: 'Form validation blocked submission (Phone number is required).',
        }),
      };

      const engine = new ApplyEngineService({
        db,
        settingsStore: runtime.settingsStore,
        profileVault: runtime.profileVault,
        projectVault: runtime.projectVault,
        discoveryService: runtime.discoveryService,
        documentGenerator: runtime.documentGenerator,
        rateLimiter: runtime.rateLimiter,
        screenshotsDir: path.join(dir, 'screenshots'),
        dataDir: dir,
        strategies: [validationStrategy],
        detectChromiumFn: async () => ({
          available: true,
          executablePath: '/usr/bin/chromium',
          channel: 'bundled',
          message: 'Ready',
        }),
        delayFn: async () => {},
      });

      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      const status = engine.getAutonomousStatus();
      expect(status.needsAttentionCount).toBe(1);
      expect(status.skippedCount).toBe(0);
      expect(status.recentResults[0]?.outcome).toBe('needs_human');
      expect(status.recentResults[0]?.message).toContain('Phone number is required');

      const rows = db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.jobId, job.id))
        .all();
      expect(rows[0]?.status).toBe('review_pending');
      expect(rows[0]?.humanPrompt).toContain('Phone number is required');
    } finally {
      runtime.dbCtx.sqlite.close();
    }
  });

  it('cools down and retries once on domain-pacer rate_limit requeues instead of skipping immediately', async () => {
    const { dir, db, runtime, job } = createFixture();
    try {
      let nowMs = Date.now();
      const strategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Mock ATS success',
        canHandle: () => true,
        apply: async () => ({
          status: 'success',
          strategyId: 'ats_hosted_form',
          message: 'Application submitted and verified.',
          screenshots: [],
          answeredQuestions: [],
          filledFields: { email: 'ada@example.com' },
        }),
      };

      const engine = new ApplyEngineService({
        db,
        settingsStore: runtime.settingsStore,
        profileVault: runtime.profileVault,
        projectVault: runtime.projectVault,
        discoveryService: runtime.discoveryService,
        documentGenerator: runtime.documentGenerator,
        rateLimiter: runtime.rateLimiter,
        screenshotsDir: path.join(dir, 'screenshots'),
        dataDir: dir,
        strategies: [strategy],
        nowFn: () => new Date(nowMs),
        detectChromiumFn: async () => ({
          available: true,
          executablePath: '/usr/bin/chromium',
          channel: 'bundled',
          message: 'Ready',
        }),
        delayFn: async (ms) => {
          nowMs += ms;
        },
      });

      const realProcessNext = engine.processNext.bind(engine);
      const processSpy = vi.spyOn(engine, 'processNext');
      let firstCall = true;
      processSpy.mockImplementation(async (opts) => {
        if (firstCall && opts?.queueItemId) {
          firstCall = false;
          const retryAt = new Date(nowMs + 1500).toISOString();
          const msg = 'rate_limit: Domain cooldown active for boards.greenhouse.io (2s).';
          db.update(applyQueueTable)
            .set({
              status: 'queued',
              nextRunAt: retryAt,
              lastError: msg,
              updatedAt: new Date(nowMs).toISOString(),
            })
            .where(eq(applyQueueTable.id, opts.queueItemId))
            .run();
          const listed = engine.listQueue({ limit: 10 });
          const queuedItem = listed.items.find((i) => i.id === opts.queueItemId) as ApplyQueueItemRecord;
          return {
            processed: false,
            item: queuedItem,
            blockedReason: msg,
          };
        }
        return realProcessNext(opts);
      });

      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      const status = engine.getAutonomousStatus();
      expect(processSpy).toHaveBeenCalledTimes(2);
      expect(status.appliedCount).toBe(1);
      expect(status.skippedCount).toBe(0);
      expect(status.recentResults[0]?.outcome).toBe('applied');
      expect(job.id).toBeGreaterThan(0);
    } finally {
      runtime.dbCtx.sqlite.close();
    }
  });
});
