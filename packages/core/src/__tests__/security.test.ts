import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeExternalHref, isSafeHttpUrl } from '@autoapply/shared';
import { conditionalFetch } from '@autoapply/connectors';
import {
  AUTH_RATE_LIMIT,
  AuthError,
  SlidingWindowRateLimiter,
  assertSafeOutboundUrl,
  createCoreRuntime,
  isAllowedOrigin,
  isPrivateOrBlockedHostname,
  sanitizeApiErrorMessage,
} from '../index';
import { applyQueueTable, documentVersionsTable, jobsTable } from '../db/schema';
import { eq } from 'drizzle-orm';

function createTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-sec-test-'));
  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'test.db'),
    logPath: path.join(dir, 'test.log'),
    vaultKeyPath: path.join(dir, '.vault.key'),
    startScheduler: false,
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });
  return {
    dir,
    runtime,
    cleanup: () => {
      runtime.dbCtx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Security Hardening & Deployment Controls', () => {
  it('locks registration after the owner account is created and revokes other sessions on password change', () => {
    const ws = createTempWorkspace();

    try {
      const owner = ws.runtime.auth.register({
        fullName: 'Workspace Owner',
        email: 'owner@example.com',
        password: 'StrongPassword#2026',
      });
      expect(owner.user.role).toBe('owner');
      expect(owner.token.length).toBeGreaterThan(32);

      // Second signup attempt must be blocked with 403 Forbidden
      expect(() =>
        ws.runtime.auth.register({
          fullName: 'Intruder Account',
          email: 'intruder@example.com',
          password: 'AnotherPassword#2026',
        })
      ).toThrowError(AuthError);

      try {
        ws.runtime.auth.register({
          fullName: 'Intruder Account',
          email: 'intruder@example.com',
          password: 'AnotherPassword#2026',
        });
      } catch (err) {
        expect(err).toBeInstanceOf(AuthError);
        expect((err as AuthError).statusCode).toBe(403);
      }

      // Create a second session for the owner, then change password from session 1
      const secondSession = ws.runtime.auth.login({
        email: 'owner@example.com',
        password: 'StrongPassword#2026',
      });
      expect(ws.runtime.auth.verifySession(secondSession.token)?.id).toBe(owner.user.id);

      ws.runtime.auth.changePassword({
        token: owner.token,
        currentPassword: 'StrongPassword#2026',
        newPassword: 'RotatedPassword#2027',
      });

      // Active session remains valid; other sessions are revoked immediately
      expect(ws.runtime.auth.verifySession(owner.token)?.id).toBe(owner.user.id);
      expect(ws.runtime.auth.verifySession(secondSession.token)).toBeNull();
    } finally {
      ws.cleanup();
    }
  });

  it('enforces sliding-window rate limiting and resets after the window expires', () => {
    let now = 1_700_000_000_000;
    const limiter = new SlidingWindowRateLimiter({ nowFn: () => now });
    const rule = { ...AUTH_RATE_LIMIT, maxRequests: 3, windowMs: 60_000 };

    expect(limiter.check('203.0.113.10', rule).allowed).toBe(true);
    expect(limiter.check('203.0.113.10', rule).allowed).toBe(true);
    expect(limiter.check('203.0.113.10', rule).allowed).toBe(true);

    const blocked = limiter.check('203.0.113.10', rule);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Different IP is unaffected
    expect(limiter.check('203.0.113.11', rule).allowed).toBe(true);

    // Window expires -> allowed again
    now += 61_000;
    expect(limiter.check('203.0.113.10', rule).allowed).toBe(true);
  });

  it('validates same-origin headers and rejects cross-origin browser requests', () => {
    expect(
      isAllowedOrigin({
        origin: 'https://my-app.run.app',
        host: 'my-app.run.app',
      })
    ).toBe(true);

    expect(
      isAllowedOrigin({
        origin: 'https://my-app.run.app',
        host: 'localhost:3000',
        appUrl: 'https://my-app.run.app',
      })
    ).toBe(true);

    expect(
      isAllowedOrigin({
        origin: 'https://evil-attacker.example',
        host: 'my-app.run.app',
        appUrl: 'https://my-app.run.app',
      })
    ).toBe(false);

    expect(
      isAllowedOrigin({
        origin: 'not-a-valid-url',
        host: 'my-app.run.app',
      })
    ).toBe(false);
  });

  it('blocks private, loopback, metadata, and non-HTTP outbound URLs', async () => {
    const blockedUrls = [
      'http://127.0.0.1:3000/api/health',
      'http://localhost:8080/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.1/internal',
      'http://192.168.1.1/router',
      'http://172.16.0.5/service',
      'http://[::1]:3000/',
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/',
      'file:///etc/passwd',
      'https://user:pass@example.com/jobs',
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafeOutboundUrl(url)).toThrow();
      await expect(conditionalFetch(url)).rejects.toThrow();
    }

    expect(isPrivateOrBlockedHostname('boards-api.greenhouse.io')).toBe(false);
    expect(assertSafeOutboundUrl('https://boards-api.greenhouse.io/v1/boards/stripe/jobs').hostname).toBe(
      'boards-api.greenhouse.io'
    );
  });

  it('blocks watcher creation for internal or metadata URLs', () => {
    const ws = createTempWorkspace();
    try {
      expect(() =>
        ws.runtime.discoveryService.createWatcher({
          label: 'Internal Metadata',
          url: 'http://169.254.169.254/latest/meta-data/',
        })
      ).toThrow();
    } finally {
      ws.cleanup();
    }
  });

  it('sanitizes external href values to prevent script and data URI injection', () => {
    expect(sanitizeExternalHref('https://example.com/apply?id=42')).toBe('https://example.com/apply?id=42');
    expect(sanitizeExternalHref('mailto:founder@example.com', { allowMailto: true })).toBe(
      'mailto:founder@example.com'
    );
    expect(sanitizeExternalHref('mailto:founder@example.com')).toBe('');
    expect(sanitizeExternalHref('javascript:alert(1)')).toBe('');
    expect(sanitizeExternalHref('JAVASCRIPT:alert(1)')).toBe('');
    expect(sanitizeExternalHref('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeExternalHref('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeExternalHref('//evil.example/phish')).toBe('');
    expect(isSafeHttpUrl('https://jobs.lever.co/acme')).toBe(true);
    expect(isSafeHttpUrl('javascript:void(0)')).toBe(false);
  });

  it('prevents directory prefix bypass in screenshot and document PDF file reads', () => {
    const ws = createTempWorkspace();
    try {
      // Prefix-sibling directory attack: <screenshotsDir>-evil/secret.png
      const siblingDir = `${path.join(ws.dir, 'screenshots')}-evil`;
      fs.mkdirSync(siblingDir, { recursive: true });
      const siblingFile = path.join(siblingDir, 'secret.png');
      fs.writeFileSync(siblingFile, 'not-a-workspace-screenshot');

      expect(() => ws.runtime.applyEngine.getScreenshotBase64(siblingFile)).toThrow(
        /outside workspace screenshots directory/i
      );

      // Document PDF outside workspace documents root
      const outsidePdf = path.join(ws.dir, 'outside.pdf');
      fs.writeFileSync(outsidePdf, '%PDF-1.4 fake');
      const nowIso = new Date().toISOString();
      const job = ws.runtime.dbCtx.db
        .insert(jobsTable)
        .values({
          jobHash: 'sec-test-job-1',
          source: 'greenhouse',
          title: 'Software Engineer',
          company: 'Acme',
          location: 'Remote',
          remoteType: 'remote',
          description: 'Build reliable TypeScript systems.',
          url: 'https://boards.greenhouse.io/acme/jobs/1',
          applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
          canonicalUrl: 'https://boards.greenhouse.io/acme/jobs/1',
          applyMethod: 'ats_form',
          status: 'eligible',
          discoveredAt: nowIso,
        })
        .returning()
        .get();

      const version = ws.runtime.dbCtx.db
        .insert(documentVersionsTable)
        .values({
          jobId: job.id,
          versionNumber: 1,
          templateId: 'classic',
          resumeJson: '{}',
          resumeText: 'Software Engineer Resume',
          resumeHtml: '<html></html>',
          resumePdfPath: outsidePdf,
          coverLetterText: 'hello',
          coverLetterHtml: '<html></html>',
          coverLetterPdfPath: outsidePdf,
          atsScore: 92,
          atsReportJson: '{}',
          truthfulnessJson: '{}',
          createdAt: nowIso,
        })
        .returning()
        .get();

      expect(() => ws.runtime.documentGenerator.getPdfBase64(version.id, 'resume')).toThrow(
        /outside the workspace documents directory/i
      );
    } finally {
      ws.cleanup();
    }
  });

  it('prevents double claims on already-running apply queue items', async () => {
    const ws = createTempWorkspace();
    try {
      const nowIso = new Date().toISOString();
      const job = ws.runtime.dbCtx.db
        .insert(jobsTable)
        .values({
          jobHash: 'sec-atomic-claim-1',
          source: 'greenhouse',
          title: 'Backend Engineer',
          company: 'Acme',
          location: 'Remote',
          remoteType: 'remote',
          description: 'Node.js & SQLite backend.',
          url: 'https://boards.greenhouse.io/acme/jobs/99',
          applyUrl: 'https://boards.greenhouse.io/acme/jobs/99',
          canonicalUrl: 'https://boards.greenhouse.io/acme/jobs/99',
          applyMethod: 'ats_form',
          status: 'eligible',
          discoveredAt: nowIso,
        })
        .returning()
        .get();

      const item = ws.runtime.dbCtx.db
        .insert(applyQueueTable)
        .values({
          jobId: job.id,
          sourceKey: 'ats_form',
          mode: 'full_auto',
          status: 'running',
          dryRun: 1,
          nextRunAt: nowIso,
          companyRoleKey: 'acme::backend engineer',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning()
        .get();

      // Attempting to process an already-running item must not reclaim or re-submit it
      const step = await ws.runtime.applyEngine.processNext({
        queueItemId: item.id,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });
      expect(step.processed).toBe(false);

      const unchanged = ws.runtime.dbCtx.db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.id, item.id))
        .get();
      expect(unchanged?.attemptCount).toBe(0);
    } finally {
      ws.cleanup();
    }
  });

  it('sanitizes 5xx internal error messages without leaking filesystem paths or corrupting URLs', () => {
    const leaked = new Error(
      'SQLITE_CONSTRAINT: UNIQUE constraint failed at /app/applet/packages/core/src/db/client.ts:42'
    );
    const safe500 = sanitizeApiErrorMessage(leaked, 500);
    expect(safe500).not.toContain('/app/applet');
    expect(safe500).not.toContain('SQLITE_');

    const pathErr = new Error('Cannot read /home/ubuntu/secret/config.json');
    const safe400 = sanitizeApiErrorMessage(pathErr, 400);
    expect(safe400).not.toContain('/home/ubuntu/secret/config.json');
    expect(safe400).toContain('[internal-path]');

    // Legitimate https:// URLs must remain intact
    const urlErr = new Error('Could not reach https://boards-api.greenhouse.io/v1/boards/stripe/jobs');
    const safeUrl = sanitizeApiErrorMessage(urlErr, 400);
    expect(safeUrl).toContain('https://boards-api.greenhouse.io/v1/boards/stripe/jobs');
  });
});
