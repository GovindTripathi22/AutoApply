import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplyEngineService,
  ApplyPacer,
  SharedBrowserLock,
  type ApplyStrategy,
} from '../apply';
import { auditLogsTable, documentVersionsTable, jobsTable } from '../db/schema';
import { createCoreRuntime } from '../runtime';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRuntime(dir: string) {
  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'test.db'),
    logPath: path.join(dir, 'test.log'),
    documentsRootDir: path.join(dir, 'docs'),
    screenshotsRootDir: path.join(dir, 'screenshots'),
    startScheduler: false,
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  runtime.profileVault.saveProfile({
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+14155551234',
    location: 'San Francisco, CA',
    headline: 'Staff Software Engineer',
    summary: 'Builds reliable distributed systems.',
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
      targetRoles: ['Backend Engineer', 'Staff Engineer'],
      locations: ['Remote', 'San Francisco'],
      remotePreference: 'any',
      salaryFloor: 160000,
      currency: 'USD',
      workAuthorization: 'US Citizen',
      noticePeriod: '2 weeks',
      expectedCtc: '160000 USD',
      relocation: false,
      excludeKeywords: [],
      preferredCompanies: [],
    },
  });

  runtime.discoveryService.checkJobFreshness = async (jobId: number) => ({
    jobId,
    status: 'eligible',
    httpStatus: 200,
    closed: false,
    message: 'Open',
  });

  return runtime;
}

function seedGreenhouseJobWithDoc(
  runtime: ReturnType<typeof createCoreRuntime>,
  dir: string,
  index: number
) {
  const nowIso = new Date().toISOString();
  const applyUrl = `https://boards.greenhouse.io/company${index}/jobs/${1000 + index}`;
  const job = runtime.dbCtx.db
    .insert(jobsTable)
    .values({
      externalId: `gh-${index}`,
      source: 'greenhouse',
      company: `Company${index}`,
      title: `Backend Engineer ${index}`,
      location: 'Remote',
      remoteType: 'remote',
      url: applyUrl,
      description: 'Build reliable TypeScript and Node.js services.',
      applyMethod: 'external_form',
      applyUrl,
      applyEmail: '',
      status: 'eligible',
      matchScore: 90,
      hardFilterPassed: 1,
      discoveredAt: nowIso,
      rawJson: JSON.stringify({}),
    })
    .returning()
    .get();

  const resumePdfPath = path.join(dir, 'docs', `gh-${index}-resume.pdf`);
  fs.mkdirSync(path.dirname(resumePdfPath), { recursive: true });
  fs.writeFileSync(resumePdfPath, '%PDF-1.4\n%AA006\n');

  const doc = runtime.dbCtx.db
    .insert(documentVersionsTable)
    .values({
      jobId: job.id,
      versionNumber: 1,
      templateId: 'classic-ats',
      resumeJson: JSON.stringify({ fullName: 'Ada Lovelace', summary: 'Engineer' }),
      resumeHtml: '<html><body>Ada Lovelace</body></html>',
      resumeText: 'Ada Lovelace TypeScript Backend Engineer',
      resumePdfPath,
      coverLetterText: 'Excited to apply.',
      coverLetterHtml: '<p>Excited to apply.</p>',
      coverLetterPdfPath: '',
      atsScore: 94,
      atsReportJson: JSON.stringify({ score: 94 }),
      truthfulnessJson: JSON.stringify({ passed: true, violations: [] }),
      iterationsRun: 1,
      approved: 1,
      editedManually: 0,
      createdAt: nowIso,
    })
    .returning()
    .get();

  return { job, doc };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AA-006: Per-domain token-bucket pacer (port from outreach)', () => {
  it('pacer_blocks_eleventh_greenhouse_apply_in_ten_minutes', async () => {
    const dir = createTempDir('aa006-gh11-');
    const runtime = makeRuntime(dir);
    try {
      let currentTime = new Date('2026-04-01T10:00:00.000Z').getTime();
      const pacer = new ApplyPacer({
        db: runtime.dbCtx.db,
        rateLimiter: runtime.rateLimiter,
        nowFn: () => new Date(currentTime),
      });

      // 10 Greenhouse applies spaced 30s apart (> 20s min gap) all succeed within 10 minutes
      for (let i = 0; i < 10; i++) {
        const decision = pacer.consume(
          `https://boards.greenhouse.io/acme-${i}/jobs/${i}`,
          new Date(currentTime),
          { isBrowserAction: true }
        );
        expect(decision.allowed).toBe(true);
        expect(decision.domain).toBe('greenhouse.io');
        expect(decision.policy.category).toBe('ats');
        currentTime += 30_000;
      }

      // 11th Greenhouse apply within the same 10-minute window is blocked cleanly
      const eleventh = pacer.consume(
        'https://boards.greenhouse.io/acme-10/jobs/10',
        new Date(currentTime),
        { isBrowserAction: true }
      );
      expect(eleventh.allowed).toBe(false);
      expect(eleventh.reason).toBe('bucket_exhausted');
      expect(eleventh.retryAfterMs).toBeGreaterThan(0);
      expect(
        pacer.isDomainInCooldown(
          'https://boards.greenhouse.io/other/jobs/99',
          new Date(currentTime)
        )
      ).toBe(true);

      // Verify apply_submit audit rows recorded both allowed and rate_limited
      const audits = runtime.dbCtx.db
        .select()
        .from(auditLogsTable)
        .where(eq(auditLogsTable.actionType, 'apply_submit'))
        .all();
      expect(audits.filter((a) => a.status === 'allowed').length).toBe(10);
      expect(audits.filter((a) => a.status === 'rate_limited').length).toBe(1);
    } finally {
      await runtime.shutdown();
    }
  });

  it('pacer_state_survives_restart', async () => {
    const dir = createTempDir('aa006-restart-');
    const baseTime = new Date('2026-04-01T12:00:00.000Z').getTime();

    // First process consumes all 10 Greenhouse tokens
    const runtime1 = makeRuntime(dir);
    try {
      let t = baseTime;
      const pacer1 = new ApplyPacer({
        db: runtime1.dbCtx.db,
        rateLimiter: runtime1.rateLimiter,
        nowFn: () => new Date(t),
      });
      for (let i = 0; i < 10; i++) {
        const res = pacer1.consume('https://boards.greenhouse.io/corp/jobs/' + i, new Date(t));
        expect(res.allowed).toBe(true);
        t += 25_000;
      }
    } finally {
      await runtime1.shutdown();
    }

    // Second process reopens the same SQLite database and instantiates a fresh ApplyPacer
    const runtime2 = makeRuntime(dir);
    try {
      const checkTime = new Date(baseTime + 10 * 25_000 + 30_000);
      const pacer2 = new ApplyPacer({
        db: runtime2.dbCtx.db,
        rateLimiter: runtime2.rateLimiter,
        nowFn: () => checkTime,
      });

      const decision = pacer2.consume('https://boards.greenhouse.io/corp/jobs/11', checkTime);
      expect(decision.allowed).toBe(false);
      expect(decision.reason).toBe('bucket_exhausted');
      expect(decision.remainingInWindow).toBe(0);
    } finally {
      await runtime2.shutdown();
    }
  });

  it('pacer_shares_browser_lock_with_outreach', async () => {
    const dir = createTempDir('aa006-lock-');
    const runtime = makeRuntime(dir);
    try {
      // createCoreRuntime injects the exact same SharedBrowserLock into ApplyEngineService and OutreachSequenceEngine
      const applyLock = runtime.applyEngine.getBrowserLock();
      const outreachLock = runtime.outreachSequenceEngine.getBrowserLock();
      expect(applyLock).toBe(outreachLock);

      // When outreach holds the shared browser lock, apply pacer blocks browser actions
      const now = new Date('2026-04-01T14:00:00.000Z');
      const acq = outreachLock.tryAcquire('outreach', now.getTime());
      expect(acq.acquired).toBe(true);

      const blockedWhileOutreachBusy = runtime.applyEngine
        .getPacer()
        .check('https://boards.greenhouse.io/acme/jobs/1', now, { isBrowserAction: true });
      expect(blockedWhileOutreachBusy.allowed).toBe(false);
      expect(blockedWhileOutreachBusy.reason).toBe('browser_busy');

      // Releasing the outreach lock allows apply to proceed again
      outreachLock.release(0, now.getTime());
      const allowedAfterRelease = runtime.applyEngine
        .getPacer()
        .check('https://boards.greenhouse.io/acme/jobs/1', now, { isBrowserAction: true });
      expect(allowedAfterRelease.allowed).toBe(true);

      // Verify reverse: if apply holds the lock, outreach sees browserLock.isBusy() === true
      const applyAcq = applyLock.tryAcquire('apply', now.getTime());
      expect(applyAcq.acquired).toBe(true);
      expect(outreachLock.isBusy()).toBe(true);
      expect(outreachLock.getOwner()).toBe('apply');
      applyLock.release(0, now.getTime());
    } finally {
      await runtime.shutdown();
    }
  });

  it('pacer_requeues_rather_than_fails_on_budget_exhaustion', async () => {
    const dir = createTempDir('aa006-requeue-');
    const runtime = makeRuntime(dir);
    try {
      const fixedNow = new Date('2026-04-01T15:00:00.000Z');
      const sharedLock = new SharedBrowserLock();
      const pacer = new ApplyPacer({
        db: runtime.dbCtx.db,
        rateLimiter: runtime.rateLimiter,
        browserLock: sharedLock,
        nowFn: () => fixedNow,
      });

      const stubStrategy: ApplyStrategy = {
        id: 'ats_hosted_form',
        name: 'Stub ATS Strategy',
        canHandle: () => true,
        apply: async () => ({
          status: 'success',
          strategyId: 'ats_hosted_form',
          message: 'Applied cleanly',
          filledFields: {},
          answeredQuestions: [],
          screenshots: [],
        }),
      };

      const engine = new ApplyEngineService({
        db: runtime.dbCtx.db,
        settingsStore: runtime.settingsStore,
        profileVault: runtime.profileVault,
        projectVault: runtime.projectVault,
        discoveryService: runtime.discoveryService,
        documentGenerator: runtime.documentGenerator,
        rateLimiter: runtime.rateLimiter,
        screenshotsDir: path.join(dir, 'screenshots'),
        strategies: [stubStrategy],
        nowFn: () => fixedNow,
        pacer,
        browserLock: sharedLock,
      });

      // Raise global external action limits so only the per-domain pacer (10/10m for greenhouse.io) triggers
      runtime.settingsStore.updateSettings({
        maxExternalActionsPerMinute: 60,
        maxExternalActionsPerDay: 500,
      });

      // Enqueue and process 10 Greenhouse jobs (all 10 succeed)
      for (let i = 1; i <= 10; i++) {
        const { job, doc } = seedGreenhouseJobWithDoc(runtime, dir, i);
        const queued = engine.enqueue({
          jobId: job.id,
          documentVersionId: doc.id,
          mode: 'auto',
          dryRun: false,
        });
        const step = await engine.processNext({
          queueItemId: queued.id,
          bypassWorkingHours: true,
          ignoreDelay: true,
        });
        expect(step.processed).toBe(true);
        expect(step.item?.status).toBe('succeeded');
      }

      // 11th Greenhouse job must be REQUEUED (status === 'queued', attemptCount === 0, future nextRunAt), NOT failed
      const { job: eleventhJob, doc: eleventhDoc } = seedGreenhouseJobWithDoc(runtime, dir, 11);
      const eleventhQueued = engine.enqueue({
        jobId: eleventhJob.id,
        documentVersionId: eleventhDoc.id,
        mode: 'auto',
        dryRun: false,
      });

      const eleventhStep = await engine.processNext({
        queueItemId: eleventhQueued.id,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });

      expect(eleventhStep.processed).toBe(false);
      expect(eleventhStep.item).not.toBeNull();
      expect(eleventhStep.item?.status).toBe('queued');
      expect(eleventhStep.item?.status).not.toBe('failed');
      expect(eleventhStep.item?.attemptCount).toBe(0);
      expect(Date.parse(eleventhStep.item!.nextRunAt)).toBeGreaterThan(fixedNow.getTime());
      expect(eleventhStep.item?.lastError).toMatch(/rate_limit/i);
    } finally {
      await runtime.shutdown();
    }
  });
});
