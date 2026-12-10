import fs from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../../../../server';
import { isReadOnlyIpcChannel } from '../../../../src/lib/ipcClient';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
} from '../security/httpSecurity';

async function startTestServer(options?: { trustProxy?: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-http-test-'));
  const created = createServerApp({
    config: {
      mode: 'dev',
      host: '127.0.0.1',
      port: 0,
      trustProxy: options?.trustProxy ?? 0,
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
    baseUrl,
    created,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await created.runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Phase 2: Sessions, Cookies, Status Codes & Server Hardening', () => {
  const prevSetupCode = process.env.OWNER_SETUP_CODE;

  afterEach(() => {
    if (prevSetupCode === undefined) delete process.env.OWNER_SETUP_CODE;
    else process.env.OWNER_SETUP_CODE = prevSetupCode;
  });

  it('persists sessions via HttpOnly SameSite=Strict cookie across reloads and clears on logout', async () => {
    const srv = await startTestServer();
    try {
      // Unauthenticated auth:me returns 200 with { user: null } (never 401)
      const beforeMe = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'auth:me' }),
      });
      expect(beforeMe.status).toBe(200);
      const beforeJson = (await beforeMe.json()) as { ok: boolean; data: { user: unknown } };
      expect(beforeJson.ok).toBe(true);
      expect(beforeJson.data.user).toBeNull();

      // Register sets HttpOnly SameSite=Strict cookie
      const regRes = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'auth:register',
          input: {
            fullName: 'Ada Lovelace',
            email: 'ada@example.com',
            password: 'StrongPassword#2026',
          },
        }),
      });
      expect(regRes.status).toBe(200);
      const setCookie = regRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('aa_session=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');
      const cookiePair = setCookie.split(';')[0]!;

      // Reload simulation: auth:me with ONLY Cookie header succeeds
      const reloadMe = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'auth:me' }),
      });
      expect(reloadMe.status).toBe(200);
      const reloadJson = (await reloadMe.json()) as {
        ok: boolean;
        data: { user: { email: string; role: string } | null };
      };
      expect(reloadJson.data.user?.email).toBe('ada@example.com');
      expect(reloadJson.data.user?.role).toBe('owner');

      // Protected channel succeeds with cookie alone
      const statsRes = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'db:stats' }),
      });
      expect(statsRes.status).toBe(200);

      // Domain errors return 400 and 404 instead of 500
      const badIcs = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'inbox:exportIcs', input: {} }),
      });
      expect(badIcs.status).toBe(400);

      const missingJob = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'jobs:toggleSaved', input: { jobId: 999999 } }),
      });
      expect(missingJob.status).toBe(404);

      // Logout clears cookie and revokes session
      const logoutRes = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'auth:logout', input: {} }),
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get('set-cookie') ?? '').toContain('Max-Age=0');

      // Old cookie is now rejected on protected routes
      const afterLogoutStats = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ channel: 'db:stats' }),
      });
      expect(afterLogoutStats.status).toBe(401);
    } finally {
      await srv.close();
    }
  });

  it('enforces OWNER_SETUP_CODE during initial owner registration', async () => {
    process.env.OWNER_SETUP_CODE = 'super-secret-setup-2026';
    const srv = await startTestServer();
    try {
      const statusRes = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'auth:getStatus' }),
      });
      const statusJson = (await statusRes.json()) as {
        ok: boolean;
        data: { hasUsers: boolean; setupCodeRequired?: boolean };
      };
      expect(statusJson.data.hasUsers).toBe(false);
      expect(statusJson.data.setupCodeRequired).toBe(true);

      // Wrong setup code -> 403
      const badReg = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'auth:register',
          input: {
            fullName: 'Ada Lovelace',
            email: 'ada@example.com',
            password: 'StrongPassword#2026',
            setupCode: 'wrong-code',
          },
        }),
      });
      expect(badReg.status).toBe(403);

      // Correct setup code -> 200
      const goodReg = await fetch(`${srv.baseUrl}/api/ipc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'auth:register',
          input: {
            fullName: 'Ada Lovelace',
            email: 'ada@example.com',
            password: 'StrongPassword#2026',
            setupCode: 'super-secret-setup-2026',
          },
        }),
      });
      expect(goodReg.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('ignores spoofed X-Forwarded-For headers when TRUST_PROXY=0 so attackers cannot bypass auth rate limits', async () => {
    const srv = await startTestServer({ trustProxy: 0 });
    try {
      // Send 16 auth:login attempts each with a DIFFERENT spoofed X-Forwarded-For IP.
      // Because TRUST_PROXY=0, Express req.ip stays 127.0.0.1 and the 16th attempt MUST hit 429!
      let lastStatus = 0;
      for (let i = 0; i < 16; i += 1) {
        const res = await fetch(`${srv.baseUrl}/api/ipc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${i + 1}`,
          },
          body: JSON.stringify({
            channel: 'auth:login',
            input: { email: `nobody${i}@example.com`, password: 'wrong-password' },
          }),
        });
        lastStatus = res.status;
      }
      expect(lastStatus).toBe(429);
    } finally {
      await srv.close();
    }
  });

  it('classifies only read-only IPC channels as retryable and never retries mutations', () => {
    expect(isReadOnlyIpcChannel('db:stats')).toBe(true);
    expect(isReadOnlyIpcChannel('auth:me')).toBe(true);
    expect(isReadOnlyIpcChannel('jobs:list')).toBe(true);
    expect(isReadOnlyIpcChannel('dashboard:getSummary')).toBe(true);

    expect(isReadOnlyIpcChannel('apply:startAutonomous')).toBe(false);
    expect(isReadOnlyIpcChannel('apply:processNext')).toBe(false);
    expect(isReadOnlyIpcChannel('outreach:sendEmail')).toBe(false);
    expect(isReadOnlyIpcChannel('documents:generate')).toBe(false);
    expect(isReadOnlyIpcChannel('auth:register')).toBe(false);
    expect(isReadOnlyIpcChannel('settings:update')).toBe(false);
  });

  it('emits HttpOnly SameSite=None Secure Partitioned cookies over HTTPS and SameSite=Strict over HTTP', () => {
    const httpsCookie = buildSessionCookieHeader('tok_test_1234567890', true);
    expect(httpsCookie).toContain('HttpOnly');
    expect(httpsCookie).toContain('SameSite=None');
    expect(httpsCookie).toContain('Secure');
    expect(httpsCookie).toContain('Partitioned');

    const httpCookie = buildSessionCookieHeader('tok_test_1234567890', false);
    expect(httpCookie).toContain('HttpOnly');
    expect(httpCookie).toContain('SameSite=Strict');
    expect(httpCookie).not.toContain('Secure');
    expect(httpCookie).not.toContain('Partitioned');

    const clearHttps = buildClearSessionCookieHeader(true);
    expect(clearHttps).toContain('Max-Age=0');
    expect(clearHttps).toContain('SameSite=None');
    expect(clearHttps).toContain('Secure');
    expect(clearHttps).toContain('Partitioned');
  });
});
