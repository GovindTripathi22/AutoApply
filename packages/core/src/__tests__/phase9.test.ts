import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatRelativePostedTime } from '@autoapply/shared';
import { createCoreRuntime, dispatchIpc } from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-phase9-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 9: Relative Posted Time, Local SLM Engine, Autonomous Auto-Apply & Custom Single Apply', () => {
  it('formats human-friendly relative posted times accurately', () => {
    const now = new Date('2026-06-15T14:30:00.000Z');

    expect(formatRelativePostedTime('2026-06-15T14:29:40.000Z', null, now)).toBe('Just now');
    expect(formatRelativePostedTime('2026-06-15T14:15:00.000Z', null, now)).toBe('Today · 15 mins ago');
    expect(formatRelativePostedTime('2026-06-15T12:20:00.000Z', null, now)).toBe('Today · 2 hours ago');
    expect(formatRelativePostedTime('2026-06-15T13:20:00.000Z', null, now)).toBe('Today · 1 hour ago');
    expect(formatRelativePostedTime('2026-06-14T10:00:00.000Z', null, now)).toBe('Yesterday · 28 hours ago');
    expect(formatRelativePostedTime('2026-06-12T10:00:00.000Z', null, now)).toBe('3 days ago');
    expect(formatRelativePostedTime('2026-06-01T10:00:00.000Z', null, now)).toBe('2 weeks ago');

    // Falls back to discoveredAt when postedAt is null
    expect(formatRelativePostedTime(null, '2026-06-15T11:30:00.000Z', now)).toBe('Today · 3 hours ago');
    expect(formatRelativePostedTime(null, null, now)).toBe('Recently');
  });

  it('LocalSlmService exposes free presets, selects models, and drafts zero-fabrication messages across tones', async () => {
    const dir = makeTempDir();
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'phase9-slm.db'),
      logPath: path.join(dir, 'phase9-slm.log'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.profileVault.saveProfile({
      fullName: 'Govind Tiwari',
      email: 'govindtripathi662@gmail.com',
      location: 'India',
      headline: 'B.Tech CS Student (Class of 2027) · TypeScript & React Developer',
      summary: 'CS undergrad graduating in 2027 building full-stack TypeScript web apps.',
      education: [
        {
          id: 'edu-1',
          school: 'IET Lucknow',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'India & Remote',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
        salaryFloor: null,
        currency: 'USD',
        preferredLocations: ['Remote', 'India'],
        relocation: true,
        remotePreference: 'any',
        targetRoles: ['Software Engineer Intern', 'Junior Full-Stack Engineer'],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 0 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 0 });
    await runtime.projectVault.createProject({
      title: 'Realtime Study Sync',
      oneLineSummary: 'Collaborative TypeScript & React notes workspace.',
      description: 'Real-time syncing with WebSockets and SQLite.',
      techStack: ['TypeScript', 'React', 'Node.js'],
      highlights: ['Used by 250 students during finals'],
      featured: true,
    });

    // Mock fetch failing (Ollama offline) -> cleanly uses zero-fabrication offline composer
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    const status = await dispatchIpc(runtime, 'slm:getStatus');
    expect(status.presets.length).toBeGreaterThanOrEqual(5);
    expect(status.presets.some((p) => p.id === 'qwen2.5:1.5b')).toBe(true);
    expect(status.engineMode).toBe('offline-composer');

    const selected = await dispatchIpc(runtime, 'slm:selectPreset', { modelId: 'gemma2:2b' });
    expect(selected.activeModel).toBe('gemma2:2b');
    expect(selected.presets.find((p) => p.id === 'gemma2:2b')?.active).toBe(true);

    const conciseDraft = await dispatchIpc(runtime, 'slm:draftEmail', {
      task: 'founder_email',
      company: 'Linear',
      roleTitle: 'Software Engineer Intern',
      recipientName: 'Karri',
      tone: 'concise',
      customAngle: 'Available immediately for remote internship',
    });
    expect(conciseDraft.subject).toContain('Linear');
    expect(conciseDraft.body).toContain('Govind Tiwari');
    expect(conciseDraft.body).toContain('Realtime Study Sync');
    expect(conciseDraft.body).toContain('Available immediately for remote internship');
    expect(conciseDraft.engineUsed).toContain('Offline');

    const techLinkedin = await dispatchIpc(runtime, 'slm:draftEmail', {
      task: 'founder_linkedin',
      company: 'PostHog',
      roleTitle: 'Junior Full-Stack Engineer',
      recipientName: 'James',
      tone: 'technical',
    });
    expect(techLinkedin.linkedinNote).toBeDefined();
    expect((techLinkedin.linkedinNote ?? '').length).toBeLessThanOrEqual(300);
    expect(techLinkedin.body).toContain('TypeScript');

    const warmCover = await dispatchIpc(runtime, 'slm:draftEmail', {
      task: 'cover_letter',
      company: 'Cal.com',
      roleTitle: 'Software Engineer Intern',
      tone: 'warm',
    });
    expect(warmCover.body).toContain('Cal.com');
    expect(warmCover.body).toContain('Govind Tiwari');
  });

  it('runs autonomous one-by-one auto-apply loop and supports custom single-job apply via IPC', async () => {
    const dir = makeTempDir();
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'phase9-apply.db'),
      logPath: path.join(dir, 'phase9-apply.log'),
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%AutoApply test pdf\n');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      sendEmailFn: async () => ({ messageId: 'mock-msg-id', transport: 'mock-smtp' }),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    // Keep dry-run enabled so no external messages are sent
    runtime.settingsStore.updateSettings({
      applyDryRun: true,
      applyKillSwitch: false,
    });

    runtime.profileVault.saveProfile({
      fullName: 'Govind Tiwari',
      email: 'govindtripathi662@gmail.com',
      location: 'India',
      headline: 'B.Tech Computer Science Student (Class of 2027)',
      summary: 'Fresher CS student building TypeScript and React apps.',
      education: [
        {
          id: 'edu-1',
          school: 'IET Lucknow',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'India & Remote',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
        salaryFloor: null,
        currency: 'USD',
        preferredLocations: ['Remote', 'India'],
        relocation: true,
        remotePreference: 'any',
        targetRoles: ['Software Engineer Intern', 'Junior Software Engineer'],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 0 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 0 });
    await runtime.projectVault.createProject({
      title: 'Campus Portal',
      oneLineSummary: 'Full-stack TypeScript & React campus web app.',
      description: 'Built with React, Node.js, and SQLite.',
      techStack: ['TypeScript', 'React', 'Node.js'],
      highlights: ['Served 300+ active students'],
      featured: true,
    });

    // Create 2 eligible jobs with direct email apply URLs for deterministic offline verification
    const job1 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Software Engineer Intern',
      company: 'Acme Startup',
      location: 'Remote',
      remoteType: 'remote',
      applyUrl: 'mailto:careers@acmestartup.com',
      description:
        'Looking for a Software Engineer Intern skilled in TypeScript, React, and Node.js. Apply via careers@acmestartup.com.',
    });
    const job2 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Junior Software Engineer',
      company: 'Beta Labs',
      location: 'Remote (India)',
      remoteType: 'remote',
      applyUrl: 'mailto:jobs@betalabs.dev',
      description:
        'Entry level Junior Software Engineer building React and TypeScript features. Email jobs@betalabs.dev.',
    });

    await dispatchIpc(runtime, 'jobs:setStatus', { jobId: job1.id, status: 'eligible' });
    await dispatchIpc(runtime, 'jobs:setStatus', { jobId: job2.id, status: 'eligible' });

    // 1. Test Custom Single-Job Apply on job1
    const customRes = await dispatchIpc(runtime, 'apply:applySingleCustom', {
      jobId: job1.id,
      templateId: 'modern-ats',
      customAngle: 'Excited about Acme Startup TypeScript stack',
      customCoverLetter: 'Hello Acme Startup team, I am Govind Tiwari, excited to contribute with TypeScript and React.',
      dryRun: true,
    });
    expect(customRes.documentVersionId).toBeGreaterThan(0);
    expect(customRes.atsScore).toBeGreaterThan(0);
    expect(customRes.queueItem.jobId).toBe(job1.id);
    expect(['dry_run', 'succeeded', 'needs_human']).toContain(customRes.queueItem.status);

    // 2. Test Autonomous Auto-Apply loop on remaining eligible job (job2)
    const started = await dispatchIpc(runtime, 'apply:startAutonomous', {
      dryRun: true,
      maxJobs: 5,
      pacingMs: 25,
    });
    expect(started.totalEligible).toBeGreaterThanOrEqual(1);

    // Wait briefly for the autonomous loop to finish processing the remaining job
    let finalStatus = await dispatchIpc(runtime, 'apply:getAutonomousStatus');
    for (let i = 0; i < 40 && finalStatus.running; i++) {
      await new Promise((r) => setTimeout(r, 100));
      finalStatus = await dispatchIpc(runtime, 'apply:getAutonomousStatus');
    }

    expect(finalStatus.running).toBe(false);
    expect(finalStatus.processedCount).toBeGreaterThanOrEqual(1);
    expect(['completed', 'stopped', 'paused_safety']).toContain(finalStatus.currentStep);

    // Stopping when idle is safe and idempotent
    const stopped = await dispatchIpc(runtime, 'apply:stopAutonomous');
    expect(stopped.running).toBe(false);
  });
});
