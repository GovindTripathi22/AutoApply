import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyQueueItemBucket } from '@autoapply/shared';
import {
  ApplyEngineService,
  createCoreRuntime,
  type ApplyStrategy,
} from '../index';
import {
  applyQueueTable,
  documentVersionsTable,
  jobsTable,
} from '../db/schema';

const tempDirs: string[] = [];

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa005-prequeue-'));
  tempDirs.push(dir);

  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'aa005.db'),
    logPath: path.join(dir, 'aa005.log'),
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
    smtpHost: '',
    smtpUser: '',
    maxExternalActionsPerMinute: 60,
    maxExternalActionsPerDay: 200,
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
      targetRoles: ['Backend Engineer'],
      locations: ['Remote'],
      remotePreference: 'remote',
      salaryFloor: 150000,
      currency: 'USD',
      workAuthorization: 'Authorized to work in the US (no sponsorship required)',
      noticePeriod: '2 weeks',
      expectedCtc: '160000 USD',
      relocation: false,
      excludeKeywords: [],
      preferredCompanies: [],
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

  const seedJob = (params: {
    externalId: string;
    company: string;
    title: string;
    score: number;
    status?: string;
    applyUrl?: string;
    applyMethod?: string;
    applyEmail?: string;
    rawJson?: Record<string, unknown>;
  }) => {
    const nowIso = new Date().toISOString();
    const job = db
      .insert(jobsTable)
      .values({
        externalId: params.externalId,
        source: 'greenhouse',
        title: params.title,
        company: params.company,
        location: 'Remote',
        remoteType: 'remote',
        url: params.applyUrl ?? `https://boards.greenhouse.io/${params.externalId}/jobs/1`,
        description: 'TypeScript backend engineering role.',
        matchScore: params.score,
        status: params.status ?? 'eligible',
        discoveredAt: nowIso,
        applyUrl: params.applyUrl ?? `https://boards.greenhouse.io/${params.externalId}/jobs/1`,
        applyMethod: params.applyMethod ?? 'external_form',
        applyEmail: params.applyEmail ?? '',
        hardFilterPassed: 1,
        rawJson: JSON.stringify(params.rawJson ?? {}),
      })
      .returning()
      .get();

    const resumePdfPath = path.join(dir, 'docs', `${params.externalId}-resume.pdf`);
    fs.mkdirSync(path.dirname(resumePdfPath), { recursive: true });
    fs.writeFileSync(resumePdfPath, '%PDF-1.4\n%stub\n');
    db.insert(documentVersionsTable)
      .values({
        jobId: job.id,
        versionNumber: 1,
        templateId: 'classic-ats',
        resumeJson: JSON.stringify({ fullName: 'Ada Lovelace', summary: 'Engineer' }),
        resumeHtml: '<html><body>Ada Lovelace</body></html>',
        resumeText: 'Ada Lovelace TypeScript Backend Engineer',
        resumePdfPath,
        coverLetterText: 'Dear Hiring Team, I am excited to apply.',
        coverLetterHtml: '<p>Dear Hiring Team</p>',
        coverLetterPdfPath: '',
        atsScore: 95,
        atsReportJson: JSON.stringify({ score: 95 }),
        truthfulnessJson: JSON.stringify({ passed: true, violations: [] }),
        iterationsRun: 1,
        approved: 1,
        editedManually: 0,
        createdAt: nowIso,
      })
      .run();

    return job;
  };

  const makeEngine = (strategies: ApplyStrategy[]) =>
    new ApplyEngineService({
      db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'screenshots'),
      dataDir: dir,
      delayFn: async () => {},
      detectChromiumFn: async () => ({
        available: true,
        executablePath: '/usr/bin/chromium',
        channel: 'bundled',
        message: 'Ready',
      }),
      strategies,
    });

  return { db, runtime, seedJob, makeEngine };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AA-005: Stop queueing jobs that cannot possibly succeed', () => {
  it('email_only_job_excluded_when_no_smtp', async () => {
    const { db, runtime, seedJob, makeEngine } = createFixture();
    try {
      const emailOnlyJob = seedJob({
        externalId: 'mail-only',
        company: 'MailOnlyCorp',
        title: 'Backend Engineer',
        score: 99,
        applyUrl: 'mailto:jobs@mailonly.io',
        applyMethod: 'email',
        applyEmail: 'jobs@mailonly.io',
      });
      const webJob = seedJob({
        externalId: 'web-ok',
        company: 'WebCorp',
        title: 'Backend Engineer',
        score: 90,
      });

      const appliedJobIds: number[] = [];
      const strategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Web Strategy',
        canHandle: () => true,
        apply: async (ctx) => {
          appliedJobIds.push(ctx.job.id);
          return {
            status: 'success',
            strategyId: 'ats_hosted_form',
            message: 'Submitted cleanly',
            filledFields: {},
            answeredQuestions: [],
            screenshots: [],
          };
        },
      };

      const engine = makeEngine([strategy]);
      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      expect(appliedJobIds).toEqual([webJob.id]);
      expect(engine.getAutonomousStatus().failedCount).toBe(0);

      // Honest skipped row recorded in review bucket (not queued/failed)
      const mailRow = db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.jobId, emailOnlyJob.id))
        .get();
      expect(mailRow?.status).toBe('cancelled');
      expect(mailRow?.lastError).toBe('mail_not_configured');
      const classified = classifyQueueItemBucket({
        status: mailRow!.status as 'cancelled',
        lastError: mailRow!.lastError,
        humanPrompt: mailRow!.humanPrompt,
        sourceKey: 'email',
        attemptCount: mailRow!.attemptCount,
      });
      expect(classified.uiBucket).toBe('review');

      // Regression: apply:listQueue response schema must accept maxAttempts = 0 for pre-queue skipped rows
      const queueRes = engine.listQueue({ limit: 50 });
      const { ApplyQueueItemRecordSchema } = await import('@autoapply/shared');
      for (const item of queueRes.items) {
        expect(() => ApplyQueueItemRecordSchema.parse(item)).not.toThrow();
      }
      expect(queueRes.items.some((i) => i.jobId === emailOnlyJob.id && i.maxAttempts === 0)).toBe(true);
    } finally {
      runtime.dbCtx.close();
    }
  });

  it('closed_job_never_enters_queue', async () => {
    const { db, runtime, seedJob, makeEngine } = createFixture();
    try {
      const closedJob = seedJob({
        externalId: 'closed-co',
        company: 'ClosedCorp',
        title: 'Staff Engineer',
        score: 99,
        status: 'closed',
      });
      const expiredJob = seedJob({
        externalId: 'expired-co',
        company: 'ExpiredCorp',
        title: 'Staff Engineer',
        score: 98,
        status: 'eligible',
        rawJson: { expiresAt: '2020-01-01T00:00:00.000Z' },
      });
      const activeJob = seedJob({
        externalId: 'active-co',
        company: 'ActiveCorp',
        title: 'Staff Engineer',
        score: 85,
      });

      const appliedJobIds: number[] = [];
      const strategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Web Strategy',
        canHandle: () => true,
        apply: async (ctx) => {
          appliedJobIds.push(ctx.job.id);
          return {
            status: 'success',
            strategyId: 'ats_hosted_form',
            message: 'Submitted cleanly',
            filledFields: {},
            answeredQuestions: [],
            screenshots: [],
          };
        },
      };

      const engine = makeEngine([strategy]);
      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      expect(appliedJobIds).toEqual([activeJob.id]);
      expect(
        db.select().from(applyQueueTable).where(eq(applyQueueTable.jobId, closedJob.id)).all()
      ).toHaveLength(0);
      expect(
        db.select().from(applyQueueTable).where(eq(applyQueueTable.jobId, expiredJob.id)).all()
      ).toHaveLength(0);
    } finally {
      runtime.dbCtx.close();
    }
  });

  it('excluded_jobs_do_not_consume_max_jobs_slots', async () => {
    const { runtime, seedJob, makeEngine } = createFixture();
    try {
      // Seed 2 higher-scored unsubmittable jobs (email-only without SMTP & expired)
      seedJob({
        externalId: 'mail-slot-hog',
        company: 'MailHog',
        title: 'Engineer',
        score: 99,
        applyUrl: 'mailto:jobs@mailhog.dev',
        applyMethod: 'email',
        applyEmail: 'jobs@mailhog.dev',
      });
      seedJob({
        externalId: 'expired-slot-hog',
        company: 'ExpiredHog',
        title: 'Engineer',
        score: 98,
        status: 'eligible',
        rawJson: { archived: true },
      });
      // Seed 2 real submittable jobs with lower scores
      const real1 = seedJob({
        externalId: 'real-1',
        company: 'RealOne',
        title: 'Engineer',
        score: 82,
      });
      const real2 = seedJob({
        externalId: 'real-2',
        company: 'RealTwo',
        title: 'Engineer',
        score: 80,
      });

      const appliedJobIds: number[] = [];
      const strategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Web Strategy',
        canHandle: () => true,
        apply: async (ctx) => {
          appliedJobIds.push(ctx.job.id);
          return {
            status: 'success',
            strategyId: 'ats_hosted_form',
            message: 'Submitted cleanly',
            filledFields: {},
            answeredQuestions: [],
            screenshots: [],
          };
        },
      };

      const engine = makeEngine([strategy]);
      // maxJobs = 2 must fill BOTH slots with real1 & real2, not lose slots to excluded jobs!
      await engine.startAutonomous({ dryRun: false, maxJobs: 2, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      expect(appliedJobIds).toEqual([real1.id, real2.id]);
      expect(engine.getAutonomousStatus().appliedCount).toBe(2);
    } finally {
      runtime.dbCtx.close();
    }
  });
});
