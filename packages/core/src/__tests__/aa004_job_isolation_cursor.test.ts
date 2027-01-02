import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplyEngineService,
  createCoreRuntime,
  type ApplyStrategy,
} from '../index';
import {
  applyQueueTable,
  autopilotStateTable,
  documentVersionsTable,
  jobsTable,
} from '../db/schema';

const tempDirs: string[] = [];

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa004-cursor-'));
  tempDirs.push(dir);

  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'aa004.db'),
    logPath: path.join(dir, 'aa004.log'),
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
  });

  runtime.profileVault.saveProfile({
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+14155550199',
    location: 'San Francisco, CA',
    headline: 'Staff Software Engineer',
    summary: 'Distributed systems and TypeScript engineer.',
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

  const db = runtime.dbCtx.db;

  const seedJob = (externalId: string, company: string, title: string, score: number) => {
    const nowIso = new Date().toISOString();
    const job = db
      .insert(jobsTable)
      .values({
        externalId,
        source: 'greenhouse',
        title,
        company,
        location: 'Remote',
        remoteType: 'remote',
        url: `https://boards.greenhouse.io/${externalId}/jobs/1`,
        description: 'TypeScript backend engineering role.',
        matchScore: score,
        status: 'eligible',
        discoveredAt: nowIso,
        applyUrl: `https://boards.greenhouse.io/${externalId}/jobs/1`,
        applyMethod: 'external_form',
        applyEmail: '',
        hardFilterPassed: 1,
      })
      .returning()
      .get();

    const resumePdfPath = path.join(dir, 'docs', `${externalId}-resume.pdf`);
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

  // Prevent real network HTTP requests during offline unit tests
  runtime.discoveryService.checkJobFreshness = async () => ({
    jobId: 0,
    status: 'eligible',
    httpStatus: 200,
    closed: false,
    message: 'Active test fixture job',
  });

  const makeEngine = (override?: {
    strategies?: ApplyStrategy[];
    browserContextLifecycle?: {
      create: () => Promise<unknown>;
      close: (ctxToken: unknown) => Promise<void>;
    };
  }) =>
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
      strategies: override?.strategies,
      browserContextLifecycle: override?.browserContextLifecycle,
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

describe('AA-004: Per-job isolation and resumable cursor', () => {
  it('engine_advances_cursor_when_strategy_throws', async () => {
    const { runtime, seedJob, makeEngine } = createFixture();
    try {
      const job1 = seedJob('throw-co', 'ThrowCorp', 'Backend Engineer', 96);
      const job2 = seedJob('ok-co', 'GoodCorp', 'Backend Engineer', 90);
      const attemptedJobIds: number[] = [];

      const throwingThenSuccessStrategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Test Strategy',
        canHandle: () => true,
        apply: async (ctx) => {
          attemptedJobIds.push(ctx.job.id);
          if (ctx.job.id === job1.id) {
            throw new Error('Unexpected DOM crash on job 1');
          }
          return {
            status: 'success',
            strategyId: 'ats_hosted_form',
            message: 'Submitted cleanly',
            filledFields: { Name: 'Ada Lovelace' },
            answeredQuestions: [],
            screenshots: [],
          };
        },
      };

      const engine = makeEngine({ strategies: [throwingThenSuccessStrategy] });
      const initialListenerCount = process.listenerCount('unhandledRejection');

      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      const status = engine.getAutonomousStatus();
      expect(attemptedJobIds).toEqual([job1.id, job2.id]);
      expect(status.running).toBe(false);
      expect(status.processedCount).toBe(2);
      expect(status.appliedCount).toBe(1);
      expect(status.failedCount).toBe(1);
      expect(process.listenerCount('unhandledRejection')).toBe(initialListenerCount);
      expect(engine.getPersistedRunCursor().lastAttemptedJobId).toBeNull();
    } finally {
      runtime.dbCtx.close();
    }
  });

  it('engine_skips_interrupted_job_once_on_restart', async () => {
    const { db, runtime, seedJob, makeEngine } = createFixture();
    try {
      const job1 = seedJob('crash-co', 'CrashCorp', 'Systems Engineer', 95);
      const job2 = seedJob('next-co', 'NextCorp', 'Systems Engineer', 90);
      const nowIso = new Date().toISOString();

      db.insert(applyQueueTable)
        .values({
          jobId: job1.id,
          sourceKey: 'greenhouse',
          mode: 'auto',
          status: 'running',
          dryRun: 0,
          priority: 80,
          attemptCount: 1,
          maxAttempts: 3,
          nextRunAt: nowIso,
          companyRoleKey: 'crashcorp::systems engineer',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      db.update(autopilotStateTable)
        .set({
          status: 'running',
          lastAttemptedJobId: job1.id,
          lastAttemptStartedAt: nowIso,
          runId: 'crashed-run-1',
          updatedAt: nowIso,
        })
        .where(eq(autopilotStateTable.id, 1))
        .run();

      const appliedInRestart: number[] = [];
      const successStrategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Success Strategy',
        canHandle: () => true,
        apply: async (ctx) => {
          appliedInRestart.push(ctx.job.id);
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

      const restartedEngine = makeEngine({ strategies: [successStrategy] });

      const crashedRow = db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.jobId, job1.id))
        .get();
      expect(crashedRow?.status).toBe('failed');
      expect(crashedRow?.lastError).toBe('interrupted');

      await restartedEngine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await restartedEngine.waitForAutonomousCompletion();
      expect(appliedInRestart).toEqual([job2.id]);

      await restartedEngine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await restartedEngine.waitForAutonomousCompletion();
      expect(appliedInRestart).toEqual([job2.id, job1.id]);
    } finally {
      runtime.dbCtx.close();
    }
  });

  it('engine_closes_browser_context_on_throw', async () => {
    const { runtime, seedJob, makeEngine } = createFixture();
    try {
      seedJob('leak-co', 'LeakGuard', 'Platform Engineer', 94);

      const createdTokens: number[] = [];
      const closedTokens: number[] = [];
      let seq = 0;

      const throwingStrategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Throwing Strategy',
        canHandle: () => true,
        apply: async () => {
          throw new Error('Fatal browser navigation error');
        },
      };

      const engine = makeEngine({
        strategies: [throwingStrategy],
        browserContextLifecycle: {
          create: async () => {
            seq += 1;
            createdTokens.push(seq);
            return seq;
          },
          close: async (token) => {
            closedTokens.push(Number(token));
          },
        },
      });

      await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
      await engine.waitForAutonomousCompletion();

      expect(createdTokens.length).toBeGreaterThan(0);
      expect(closedTokens).toEqual(createdTokens);
    } finally {
      runtime.dbCtx.close();
    }
  });
});
