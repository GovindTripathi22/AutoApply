import fs from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../../../../server';
import {
  DEFAULT_ADMIN_EMAIL,
  isAuthorizedAdminEmail,
  readConfinedScreenshotDataUrl,
} from '../index';
import { dispatchIpc } from '../ipcHandler';

async function startAdminTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-admin-test-'));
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
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    dir,
    baseUrl,
    created,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await created.runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function postIpc(baseUrl: string, channel: string, input?: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}/api/ipc`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ channel, input }),
  });
  const json = (await res.json()) as { ok: boolean; data?: unknown; error?: string };
  return { status: res.status, json };
}

describe('Admin Console Security, User Telemetry & Browser Preview Confinement', () => {
  const prevAdminEmail = process.env.ADMIN_EMAIL;

  afterEach(() => {
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  });

  it('authorizes only the exact configured Gmail address in constant time', () => {
    delete process.env.ADMIN_EMAIL;
    expect(isAuthorizedAdminEmail(DEFAULT_ADMIN_EMAIL)).toBe(true);
    expect(isAuthorizedAdminEmail(`  ${DEFAULT_ADMIN_EMAIL.toUpperCase()}  `)).toBe(true);
    expect(isAuthorizedAdminEmail('someoneelse@gmail.com')).toBe(false);
    expect(isAuthorizedAdminEmail('govindtripathi662@gmail.com.evil.com')).toBe(false);
    expect(isAuthorizedAdminEmail('')).toBe(false);
  });

  it('rejects path traversal in screenshot preview loader and reads only confined PNG files', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-shot-confine-'));
    try {
      const shotsDir = path.join(tmpRoot, 'screenshots');
      fs.mkdirSync(shotsDir, { recursive: true });
      const outsideSecret = path.join(tmpRoot, 'secret.png');
      const insideShot = path.join(shotsDir, 'step-1.png');
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
      fs.writeFileSync(outsideSecret, pngBytes);
      fs.writeFileSync(insideShot, pngBytes);

      expect(readConfinedScreenshotDataUrl(outsideSecret, shotsDir)).toBeNull();
      expect(readConfinedScreenshotDataUrl(path.join(shotsDir, '../secret.png'), shotsDir)).toBeNull();
      expect(readConfinedScreenshotDataUrl('/etc/passwd', shotsDir)).toBeNull();

      const valid = readConfinedScreenshotDataUrl(insideShot, shotsDir);
      expect(valid).toMatch(/^data:image\/png;base64,/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('strictly blocks unauthenticated and non-admin accounts (even first owner) and grants full telemetry only to authorized admin Gmail', async () => {
    delete process.env.ADMIN_EMAIL;
    const srv = await startAdminTestServer();
    try {
      // 1. Unauthenticated access to admin channels returns 401
      const unauth = await postIpc(srv.baseUrl, 'admin:getOverview', {});
      expect(unauth.status).toBe(401);

      const unauthPreview = await postIpc(srv.baseUrl, 'admin:getBrowserPreview', {});
      expect(unauthPreview.status).toBe(401);

      // 2. Register a regular user first (even though first user is role='owner', they are NOT admin)
      const regularReg = await postIpc(srv.baseUrl, 'auth:register', {
        fullName: 'Alice Candidate',
        email: 'alice@example.com',
        password: 'AlicePassword#2026',
      });
      expect(regularReg.status).toBe(200);
      const regularData = regularReg.json.data as {
        token: string;
        user: { id: number; email: string; isAdmin?: boolean; loginId?: string };
      };
      expect(regularData.user.isAdmin).toBe(false);
      expect(regularData.user.loginId).toMatch(/^USR-\d{4}$/);

      // Non-admin must receive 403 on all admin channels
      const nonAdminOverview = await postIpc(
        srv.baseUrl,
        'admin:getOverview',
        {},
        regularData.token
      );
      expect(nonAdminOverview.status).toBe(403);

      const nonAdminPreview = await postIpc(
        srv.baseUrl,
        'admin:getBrowserPreview',
        {},
        regularData.token
      );
      expect(nonAdminPreview.status).toBe(403);

      const nonAdminCapture = await postIpc(
        srv.baseUrl,
        'admin:captureBrowserFrame',
        {},
        regularData.token
      );
      expect(nonAdminCapture.status).toBe(403);

      // Defense-in-depth: direct dispatchIpc without Express middleware also rejects non-admin
      await expect(
        dispatchIpc(srv.created.runtime, 'admin:getOverview', {
          token: regularData.token,
        })
      ).rejects.toThrow(/restricted/i);

      // 3. Seed a job + application attributed to Alice so Admin can see where she is applying
      const nowIso = new Date().toISOString();
      const jobRes = srv.created.runtime.dbCtx.sqlite
        .prepare(
          `INSERT INTO jobs (external_id, source, title, company, location, url, apply_url, description, discovered_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'ext-stripe-1',
          'greenhouse',
          'Software Engineer',
          'Stripe',
          'Remote',
          'https://stripe.com/jobs/1',
          'https://boards.greenhouse.io/stripe/jobs/1',
          'Build payments infrastructure',
          nowIso
        );
      srv.created.runtime.dbCtx.sqlite
        .prepare(
          `INSERT INTO applications (job_id, user_id, status, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(Number(jobRes.lastInsertRowid), regularData.user.id, 'applied', nowIso, nowIso);

      // 4. Register the authorized admin Gmail account
      const adminReg = await postIpc(srv.baseUrl, 'auth:register', {
        fullName: 'Govind Tripathi',
        email: DEFAULT_ADMIN_EMAIL,
        password: 'AdminStrongPassword#2026',
      });
      expect(adminReg.status).toBe(200);
      const adminData = adminReg.json.data as {
        token: string;
        user: { id: number; email: string; role: string; isAdmin?: boolean; loginId?: string };
      };
      expect(adminData.user.isAdmin).toBe(true);
      expect(adminData.user.role).toBe('owner');
      expect(adminData.user.loginId).toMatch(/^USR-\d{4}$/);

      // 5. Admin overview succeeds with full user list, Login IDs, active states, applications & security log
      const overviewRes = await postIpc(srv.baseUrl, 'admin:getOverview', {}, adminData.token);
      expect(overviewRes.status).toBe(200);
      const overview = overviewRes.json.data as {
        authorizedAdminEmail: string;
        totals: { totalUsers: number; activeUsersNow: number; totalApplications: number };
        users: Array<{
          id: number;
          email: string;
          loginId: string;
          activityState: string;
          activeTargetCompanies: string[];
          totalApplications: number;
        }>;
        recentLogins: Array<{ email: string; eventType: string }>;
      };

      expect(overview.authorizedAdminEmail).toBe(DEFAULT_ADMIN_EMAIL);
      expect(overview.totals.totalUsers).toBe(2);
      expect(overview.totals.activeUsersNow).toBe(2);
      expect(overview.totals.totalApplications).toBe(1);

      const aliceRow = overview.users.find((u) => u.email === 'alice@example.com');
      expect(aliceRow).toBeDefined();
      expect(aliceRow?.loginId).toBe(regularData.user.loginId);
      expect(aliceRow?.activityState).toBe('active');
      expect(aliceRow?.activeTargetCompanies).toContain('Stripe');
      expect(aliceRow?.totalApplications).toBe(1);

      // Unauthorized attempt by Alice was logged in security audit
      expect(
        overview.recentLogins.some(
          (ev) => ev.email === 'alice@example.com' && ev.eventType === 'access_denied'
        )
      ).toBe(true);

      // 6. Admin browser preview endpoint works for admin
      const previewRes = await postIpc(
        srv.baseUrl,
        'admin:getBrowserPreview',
        { limit: 8 },
        adminData.token
      );
      expect(previewRes.status).toBe(200);
      const preview = previewRes.json.data as { agentRunning: boolean; recentFrames: unknown[] };
      expect(typeof preview.agentRunning).toBe('boolean');
      expect(Array.isArray(preview.recentFrames)).toBe(true);

      // 7. Admin cannot revoke or suspend their own account
      const selfSuspend = await postIpc(
        srv.baseUrl,
        'admin:toggleUserActive',
        { userId: adminData.user.id, suspended: true },
        adminData.token
      );
      expect(selfSuspend.status).toBe(400);

      // 8. Admin can revoke Alice's sessions and suspend her account
      const revokeRes = await postIpc(
        srv.baseUrl,
        'admin:revokeUserSessions',
        { userId: regularData.user.id },
        adminData.token
      );
      expect(revokeRes.status).toBe(200);

      // Alice's revoked token is immediately rejected
      const aliceAfterRevoke = await postIpc(srv.baseUrl, 'db:stats', {}, regularData.token);
      expect(aliceAfterRevoke.status).toBe(401);

      // Suspend Alice and confirm login is blocked with 403
      const suspendRes = await postIpc(
        srv.baseUrl,
        'admin:toggleUserActive',
        { userId: regularData.user.id, suspended: true },
        adminData.token
      );
      expect(suspendRes.status).toBe(200);

      const suspendedLogin = await postIpc(srv.baseUrl, 'auth:login', {
        email: 'alice@example.com',
        password: 'AlicePassword#2026',
      });
      expect(suspendedLogin.status).toBe(403);

      // Reactivate Alice and confirm login succeeds again
      const reactivateRes = await postIpc(
        srv.baseUrl,
        'admin:toggleUserActive',
        { userId: regularData.user.id, suspended: false },
        adminData.token
      );
      expect(reactivateRes.status).toBe(200);

      const reactivatedLogin = await postIpc(srv.baseUrl, 'auth:login', {
        email: 'alice@example.com',
        password: 'AlicePassword#2026',
      });
      expect(reactivatedLogin.status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});
