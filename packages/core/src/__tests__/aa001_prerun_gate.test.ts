import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplyEngineService,
  applyQueueTable,
  createCoreRuntime,
  getDoctorChromiumSeverity,
} from '../index';
import { evaluateDoctorChecks } from '../../../../scripts/doctor';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createRuntimeWithCompleteProfile(dir: string) {
  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'aa001.db'),
    logPath: path.join(dir, 'aa001.log'),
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
    phone: '+14155552671',
    location: 'San Francisco, CA',
    headline: 'Software Engineer',
    summary: 'Builds distributed systems.',
    linkedinUrl: 'https://linkedin.com/in/ada',
    githubUrl: 'https://github.com/ada',
    portfolioUrl: '',
    education: [
      {
        id: 'edu-1',
        school: 'University of London',
        degree: 'B.S.',
        field: 'Computer Science',
        startDate: '2020',
        endDate: '2024',
      },
    ],
    experience: [],
    preferences: {
      workAuthorization: 'Authorized to work in US',
      noticePeriod: 'Immediate',
      currentCtc: '',
      expectedCtc: '$140,000',
      salaryFloor: null,
      currency: 'USD',
      preferredLocations: ['Remote'],
      relocation: true,
      remotePreference: 'any',
      targetRoles: ['Software Engineer'],
      blacklistCompanies: [],
      blacklistKeywords: [],
    },
  });
  return runtime;
}

describe('AA-001: Pre-run gate replaces per-job environment failures', () => {
  it('prerun_gate_blocks_whole_run_when_chromium_missing', async () => {
    const dir = makeTempDir('aa001-chromium-missing-');
    const runtime = createRuntimeWithCompleteProfile(dir);
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 3 });

    const job = await runtime.discoveryService.createManualJob({
      title: 'Backend Engineer',
      company: 'Acme Corp',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      description: 'TypeScript backend engineer role.',
    });
    runtime.discoveryService.setJobStatus(job.id, 'eligible');

    let detectCalls = 0;
    const engine = new ApplyEngineService({
      db: runtime.dbCtx.db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'shots'),
      dataDir: dir,
      detectChromiumFn: async () => {
        detectCalls += 1;
        return {
          available: false,
          channel: null,
          executablePath: null,
        };
      },
    });

    const status = await engine.startAutonomous({ dryRun: false, pacingMs: 0 });
    expect(status.running).toBe(false);
    expect(status.preRunGate?.ready).toBe(false);
    expect(status.preRunGate?.blockingIds).toContain('chromium');

    const chromiumCheck = status.preRunGate?.checks.find((c) => c.id === 'chromium');
    expect(chromiumCheck?.status).toBe('fail');
    expect(chromiumCheck?.blocksRun).toBe(true);
    expect(chromiumCheck?.fixAction).toEqual({ kind: 'install_chromium' });

    // Zero queue items created when gate fails
    const queuedRows = runtime.dbCtx.db.select().from(applyQueueTable).all();
    expect(queuedRows.length).toBe(0);

    // 10-minute cache prevents re-probing Chromium until invalidated
    const secondCheck = await engine.runPreRunGate();
    expect(secondCheck.ready).toBe(false);
    expect(detectCalls).toBe(1);

    engine.invalidatePreRunGateCache();
    await engine.runPreRunGate();
    expect(detectCalls).toBe(2);
  });

  it('prerun_gate_lists_exact_missing_profile_fields', async () => {
    const dir = makeTempDir('aa001-missing-profile-');
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'aa001-profile.db'),
      logPath: path.join(dir, 'aa001-profile.log'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    // Save partial profile missing Phone Number and Current City / Location
    runtime.profileVault.saveProfile({
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '',
      location: '',
      headline: 'Engineer',
      summary: 'Summary',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: '',
      education: [
        {
          id: 'edu-1',
          school: 'State U',
          degree: 'B.S.',
          field: 'CS',
          startDate: '2020',
          endDate: '2024',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'Authorized',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '$120k',
        salaryFloor: null,
        currency: 'USD',
        preferredLocations: ['Remote'],
        relocation: true,
        remotePreference: 'any',
        targetRoles: ['Engineer'],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 2 });

    const engine = new ApplyEngineService({
      db: runtime.dbCtx.db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'shots'),
      dataDir: dir,
      detectChromiumFn: async () => ({
        available: true,
        channel: 'bundled',
        executablePath: '/usr/bin/chromium',
      }),
    });

    const gate = await engine.runPreRunGate({ forceRefresh: true });
    expect(gate.ready).toBe(false);
    expect(gate.blockingIds).toContain('preflight_profile');
    expect(gate.missingProfileFields).toContain('Phone Number');
    expect(gate.missingProfileFields).toContain('Current City / Location');
    expect(gate.missingProfileFields).not.toContain('Full Name');
    expect(gate.missingProfileFields).not.toContain('Email Address');

    const profileCheck = gate.checks.find((c) => c.id === 'preflight_profile');
    expect(profileCheck?.fixAction?.kind).toBe('open_profile');
    expect(profileCheck?.detail).toContain('Phone Number');
    expect(profileCheck?.detail).toContain('Current City / Location');
  });

  it('prerun_gate_mail_absent_does_not_block_but_sets_exclusion', async () => {
    const dir = makeTempDir('aa001-mail-absent-');
    const runtime = createRuntimeWithCompleteProfile(dir);
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 3 });

    runtime.settingsStore.updateSettings({
      emailTransport: 'smtp',
      smtpHost: '',
      smtpUser: '',
    });

    const engine = new ApplyEngineService({
      db: runtime.dbCtx.db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'shots'),
      dataDir: dir,
      detectChromiumFn: async () => ({
        available: true,
        channel: 'bundled',
        executablePath: '/usr/bin/chromium',
      }),
    });

    const gate = await engine.runPreRunGate({ forceRefresh: true });
    expect(gate.ready).toBe(true);
    expect(gate.blockingIds).toEqual([]);
    expect(gate.excludeEmailOnlyJobs).toBe(true);

    const mailCheck = gate.checks.find((c) => c.id === 'mail_transport');
    expect(mailCheck?.status).toBe('warn');
    expect(mailCheck?.blocksRun).toBe(false);
  });

  it('doctor_marks_chromium_fail_when_apply_enabled', async () => {
    expect(getDoctorChromiumSeverity('auto')).toBe('fail');
    expect(getDoctorChromiumSeverity('review_first')).toBe('fail');
    expect(getDoctorChromiumSeverity('manual')).toBe('warn');

    const checksAuto = await evaluateDoctorChecks({
      applyMode: 'auto',
      detectChromiumFn: async () => ({
        available: false,
        channel: null,
        executablePath: null,
      }),
    });
    const chromiumAuto = checksAuto.find((c) => c.name === 'Playwright Chromium');
    expect(chromiumAuto?.status).toBe('fail');

    const checksManual = await evaluateDoctorChecks({
      applyMode: 'manual',
      detectChromiumFn: async () => ({
        available: false,
        channel: null,
        executablePath: null,
      }),
    });
    const chromiumManual = checksManual.find((c) => c.name === 'Playwright Chromium');
    expect(chromiumManual?.status).toBe('warn');
  });
});
