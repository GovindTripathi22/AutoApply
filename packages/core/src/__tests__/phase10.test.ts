import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applicationsTable,
  createCoreRuntime,
  dispatchIpc,
  jobsTable,
} from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-phase10-'));
  tempDirs.push(dir);
  return dir;
}

function makeRuntime() {
  const dir = makeTempDir();
  return createCoreRuntime({
    dbPath: path.join(dir, 'phase10.db'),
    logPath: path.join(dir, 'phase10.log'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: process.platform,
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 10: Local Authentication, Saved Jobs, Notifications & CSV Export', () => {
  it('runs complete local auth lifecycle (register, login, update, change password, recovery reset, logout)', async () => {
    const runtime = makeRuntime();

    // Seed profile hint so getStatus suggests name/email cleanly before first signup
    const currentProfile = runtime.profileVault.getProfile();
    runtime.profileVault.saveProfile({
      ...currentProfile,
      fullName: 'Govind Tiwari',
      email: 'govind@example.com',
    });

    const initialStatus = await dispatchIpc(runtime, 'auth:getStatus');
    expect(initialStatus.hasUsers).toBe(false);
    expect(initialStatus.suggestedName).toBe('Govind Tiwari');
    expect(initialStatus.suggestedEmail).toBe('govind@example.com');

    // Register first owner account
    const reg = await dispatchIpc(runtime, 'auth:register', {
      fullName: 'Govind Tiwari',
      email: 'govind@example.com',
      password: 'StrongPassword#2027',
    });
    expect(reg.user.role).toBe('owner');
    expect(reg.token.length).toBeGreaterThanOrEqual(32);
    expect(reg.recoveryKey).toMatch(/^AA-[A-F0-9]{4}-/);

    // Second registration rejected (workspace locked after owner creation)
    await expect(
      dispatchIpc(runtime, 'auth:register', {
        fullName: 'Duplicate User',
        email: 'GOVIND@example.com',
        password: 'AnotherPassword#2027',
      })
    ).rejects.toThrow(/registration is closed|already exists/i);

    // auth:me resolves valid token and rejects bogus token
    const meValid = await dispatchIpc(runtime, 'auth:me', { token: reg.token });
    expect(meValid.user?.email).toBe('govind@example.com');
    const meInvalid = await dispatchIpc(runtime, 'auth:me', { token: 'invalid-token-000000000' });
    expect(meInvalid.user).toBeNull();

    // Login rejects wrong password & succeeds with correct password
    await expect(
      dispatchIpc(runtime, 'auth:login', {
        email: 'govind@example.com',
        password: 'WrongPassword123',
      })
    ).rejects.toThrow(/invalid email or password/i);

    const loginRes = await dispatchIpc(runtime, 'auth:login', {
      email: 'govind@example.com',
      password: 'StrongPassword#2027',
    });
    expect(loginRes.user.id).toBe(reg.user.id);

    // Update display name
    const updated = await dispatchIpc(runtime, 'auth:updateAccount', {
      token: loginRes.token,
      fullName: 'Govind K. Tiwari',
    });
    expect(updated.user.fullName).toBe('Govind K. Tiwari');

    // Change password & rotate recovery key
    const pwChange = await dispatchIpc(runtime, 'auth:changePassword', {
      token: loginRes.token,
      currentPassword: 'StrongPassword#2027',
      newPassword: 'UpdatedPassword#2028',
    });
    expect(pwChange.ok).toBe(true);
    expect(pwChange.recoveryKey).not.toBe(reg.recoveryKey);

    // Reset password using new recovery key & ensure previous sessions are revoked
    const resetRes = await dispatchIpc(runtime, 'auth:resetPassword', {
      email: 'govind@example.com',
      recoveryKey: pwChange.recoveryKey,
      newPassword: 'ResetPassword#2029',
    });
    expect(resetRes.user.email).toBe('govind@example.com');
    expect(resetRes.recoveryKey).toBeTruthy();

    const oldSessionAfterReset = await dispatchIpc(runtime, 'auth:me', { token: loginRes.token });
    expect(oldSessionAfterReset.user).toBeNull();

    const newSessionAfterReset = await dispatchIpc(runtime, 'auth:me', { token: resetRes.token });
    expect(newSessionAfterReset.user?.id).toBe(reg.user.id);

    // Logout revokes current session
    const out = await dispatchIpc(runtime, 'auth:logout', { token: resetRes.token });
    expect(out.ok).toBe(true);
    const afterLogout = await dispatchIpc(runtime, 'auth:me', { token: resetRes.token });
    expect(afterLogout.user).toBeNull();

    runtime.dbCtx.close();
  });

  it('persists Saved Jobs bookmarks, in-app notifications, and dailyApplicationGoal setting', async () => {
    const runtime = makeRuntime();
    const nowIso = new Date().toISOString();

    const insertedJob = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        source: 'greenhouse',
        externalId: 'phase10-job-1',
        title: 'Software Engineer Intern',
        company: 'Acme Labs',
        location: 'Remote',
        remoteType: 'remote',
        description: 'Build TypeScript web apps.',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
        canonicalUrl: 'https://boards.greenhouse.io/acme/jobs/1',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        status: 'eligible',
        hardFilterPassed: 1,
        discoveredAt: nowIso,
      })
      .returning()
      .get();

    // Bookmark toggle ON then OFF
    const savedOn = await dispatchIpc(runtime, 'jobs:toggleSaved', { jobId: insertedJob.id });
    expect(savedOn.saved).toBe(true);
    expect(savedOn.savedJobIds).toContain(insertedJob.id);

    const listed = await dispatchIpc(runtime, 'jobs:listSaved');
    expect(listed.jobIds).toEqual([insertedJob.id]);

    const savedOff = await dispatchIpc(runtime, 'jobs:toggleSaved', { jobId: insertedJob.id });
    expect(savedOff.saved).toBe(false);
    expect(savedOff.savedJobIds).toEqual([]);

    // In-app notifications create + mark read
    runtime.auth.addNotification({
      kind: 'interview',
      title: 'Interview invite from Acme Labs',
      message: 'Recruiter invited you to a 30-minute technical chat.',
      targetSection: 'inbox',
    });

    const notifBefore = await dispatchIpc(runtime, 'notifications:list');
    expect(notifBefore.unreadCount).toBe(1);
    expect(notifBefore.notifications[0]?.title).toContain('Acme Labs');

    const afterRead = await dispatchIpc(runtime, 'notifications:markRead', { all: true });
    expect(afterRead.unreadCount).toBe(0);

    // Daily goal setting updates and persists
    const updatedSettings = await dispatchIpc(runtime, 'settings:update', {
      dailyApplicationGoal: 10,
    });
    expect(updatedSettings.settings.dailyApplicationGoal).toBe(10);

    runtime.dbCtx.close();
  });

  it('exports applications to CSV and neutralizes spreadsheet formula injection', async () => {
    const runtime = makeRuntime();
    const nowIso = new Date().toISOString();

    const job = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        source: 'lever',
        externalId: 'phase10-csv-job',
        title: '=CMD() Frontend Intern',
        company: '+Evil, Corp',
        location: 'Bengaluru',
        remoteType: 'hybrid',
        description: 'React & TypeScript',
        applyUrl: 'https://jobs.lever.co/evil/123',
        canonicalUrl: 'https://jobs.lever.co/evil/123',
        url: 'https://jobs.lever.co/evil/123',
        status: 'applied',
        hardFilterPassed: 1,
        matchScore: 91,
        discoveredAt: nowIso,
      })
      .returning()
      .get();

    runtime.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: job.id,
        status: 'submitted',
        submittedAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const csvRes = await dispatchIpc(runtime, 'applications:exportCsv');
    expect(csvRes.rowCount).toBe(1);
    expect(csvRes.fileName).toMatch(/^autoapply-applications-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csvRes.csv).toContain("'=CMD() Frontend Intern");
    expect(csvRes.csv).toContain(`"'+Evil, Corp"`);
    expect(csvRes.csv).toContain('https://jobs.lever.co/evil/123');

    runtime.dbCtx.close();
  });
});
