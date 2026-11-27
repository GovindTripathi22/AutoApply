import fs from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ChromiumNotFoundError,
  setChromiumProviderForTests,
} from '@autoapply/connectors';
import { createServerApp } from '../../../../server';
import { createCoreRuntime } from '../runtime';
import {
  POLLING_API_RATE_LIMIT,
  POLLING_IPC_CHANNELS,
  SlidingWindowRateLimiter,
} from '../security/httpSecurity';

describe('Phase 3 & 4: Polling Budget, Non-Retryable Failures & Health Check', () => {
  afterEach(() => {
    setChromiumProviderForTests(null);
  });

  it('survives 10 minutes of concurrent Dashboard + Autopilot polling with zero 429s', () => {
    let fakeNow = 1_700_000_000_000;
    const limiter = new SlidingWindowRateLimiter({ nowFn: () => fakeNow });

    // Verify expected polling channels are enrolled in the polling rate limit bucket
    expect(POLLING_IPC_CHANNELS.has('apply:getAutonomousStatus')).toBe(true);
    expect(POLLING_IPC_CHANNELS.has('apply:listQueue')).toBe(true);
    expect(POLLING_IPC_CHANNELS.has('autopilot:getStatus')).toBe(true);
    expect(POLLING_IPC_CHANNELS.has('autopilot:listTasks')).toBe(true);

    // Simulate 10 minutes (600s) of:
    // - Dashboard polling apply:getAutonomousStatus + apply:listQueue every 2s (60/min)
    // - Autopilot polling autopilot:getStatus + autopilot:listTasks every 4s (30/min)
    // - Discovery progress polling every 1s (60/min)
    // Total = 150 calls/min, well within POLLING_API_RATE_LIMIT (600/min).
    let blockedCount = 0;
    const baseTime = 1_700_000_000_000;
    for (let sec = 0; sec < 600; sec += 1) {
      fakeNow = baseTime + sec * 1000;
      const callsThisSecond: string[] = ['discovery:getProgress'];
      if (sec % 2 === 0) {
        callsThisSecond.push('apply:getAutonomousStatus', 'apply:listQueue');
      }
      if (sec % 4 === 0) {
        callsThisSecond.push('autopilot:getStatus', 'autopilot:listTasks');
      }
      for (const ch of callsThisSecond) {
        expect(POLLING_IPC_CHANNELS.has(ch)).toBe(true);
        const res = limiter.check('127.0.0.1:poll', POLLING_API_RATE_LIMIT);
        if (!res.allowed) blockedCount += 1;
      }
    }

    expect(blockedCount).toBe(0);
  });

  it('marks queue item immediately failed (no retry loop) when Chromium is missing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-phase34-'));
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'test.sqlite'),
      logPath: path.join(dir, 'test.log'),
      documentsRootDir: path.join(dir, 'documents'),
      screenshotsRootDir: path.join(dir, 'screenshots'),
      fetchFn: async () => new Response('<html><body>Apply Now</body></html>', { status: 200 }),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: process.platform,
        arch: process.arch,
        version: '0.1.0',
        dataDir: dir,
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    try {
      // Seed minimal valid profile and job
      runtime.profileVault.saveProfile({
        ...runtime.profileVault.getProfile(),
        fullName: 'Grace Hopper',
        email: 'grace@example.com',
        phone: '+1-555-0100',
        location: 'New York, NY',
        headline: 'Staff Software Engineer',
        summary: 'Built compilers and reliable systems.',
      });

      const job = await runtime.discoveryService.createManualJob({
        title: 'Senior TypeScript Engineer',
        company: 'Acme Systems',
        location: 'Remote',
        remoteFlag: true,
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/12345',
        description: 'Build reliable TypeScript systems and automated tests.',
      });

      // Create an approved document version directly so apply engine reaches Playwright launch
      const resumePath = path.join(dir, 'documents', 'resume.pdf');
      fs.mkdirSync(path.dirname(resumePath), { recursive: true });
      fs.writeFileSync(resumePath, '%PDF-1.4\n%%EOF\n');
      const now = new Date().toISOString();
      const insertedDoc = runtime.dbCtx.sqlite
        .prepare(
          `INSERT INTO document_versions (
            job_id, version_number, template_id, resume_json, resume_html, resume_text, resume_pdf_path,
            cover_letter_text, cover_letter_html, cover_letter_pdf_path,
            ats_score, ats_report_json, truthfulness_json, iterations_run, edited_manually, approved, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          job.id,
          1,
          'classic-ats',
          JSON.stringify({
            fullName: 'Grace Hopper',
            email: 'grace@example.com',
            phone: '+1-555-0100',
            location: 'New York, NY',
            headline: 'Staff Software Engineer',
            links: [],
            summary: 'Built compilers.',
            skills: ['TypeScript'],
            experience: [],
            projects: [],
            education: [],
            certifications: [],
          }),
          '<html></html>',
          'Grace Hopper Staff Software Engineer Built compilers TypeScript',
          resumePath,
          'Dear Hiring Team',
          '<html></html>',
          resumePath,
          92,
          JSON.stringify({
            overallScore: 92,
            passed: true,
            breakdown: {
              keywordCoverage: 90,
              sectionPresence: 95,
              parseability: 95,
              lengthFit: 90,
              dateConsistency: 90,
              contactDetection: 95,
            },
            matchedKeywords: ['TypeScript'],
            missingKeywords: [],
            extractedTextLength: 400,
            pageCount: 1,
            allowedPages: 1,
            warnings: [],
          }),
          JSON.stringify({ passed: true, violations: [] }),
          1,
          0,
          1,
          now
        );
      const docVersionId = Number(insertedDoc.lastInsertRowid);

      // Force Chromium launcher to throw ChromiumNotFoundError
      setChromiumProviderForTests(async () => ({
        launch: async () => {
          throw new ChromiumNotFoundError();
        },
        launchPersistentContext: async () => {
          throw new ChromiumNotFoundError();
        },
        executablePath: () => '/nonexistent/chromium',
      }));

      const queued = runtime.applyEngine.enqueue({
        jobId: job.id,
        documentVersionId: docVersionId,
        mode: 'auto',
        dryRun: false,
        priority: 80,
      });

      const result = await runtime.applyEngine.processNext({
        queueItemId: queued.id,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });

      expect(result.processed).toBe(true);
      expect(result.item?.status).toBe('failed');
      expect(result.item?.attemptCount).toBe(1);
      expect(result.item?.lastError).toMatch(/Chromium not found/i);
      expect(result.item?.lastError).toMatch(/npx playwright install chromium/i);
    } finally {
      await runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes rich runtime health diagnostics at GET /api/health', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-health-'));
    const created = createServerApp({
      config: {
        mode: 'dev',
        host: '127.0.0.1',
        port: 0,
        trustProxy: 0,
        dataDir: dir,
        distDir: path.join(dir, 'dist'),
      },
      startScheduler: false,
    });
    const server = await new Promise<import('http').Server>((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        runtime: string;
        mode: string;
        database: { ok: boolean };
        browser: { available: boolean };
        provider: { active: string; configured: boolean };
      };
      expect(body.ok).toBe(true);
      expect(body.runtime).toBe('web');
      expect(body.mode).toBe('dev');
      expect(body.database.ok).toBe(true);
      expect(typeof body.browser.available).toBe('boolean');
      expect(typeof body.provider.active).toBe('string');
      expect(typeof body.provider.configured).toBe('boolean');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await created.runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
