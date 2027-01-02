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
      phone: '+91 9876543210',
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
    expect(finalStatus.recentResults.length).toBeGreaterThanOrEqual(1);
    expect(finalStatus.recentResults[0].applyUrl).toBeTruthy();
    expect(finalStatus.recentResults[0].atsScore).toBeGreaterThan(0);
    expect(finalStatus.recentResults[0].documentVersionId).toBeGreaterThan(0);
    expect(finalStatus.recentResults[0].queueItemId).toBeGreaterThan(0);

    // Stopping when idle is safe and idempotent
    const stopped = await dispatchIpc(runtime, 'apply:stopAutonomous');
    expect(stopped.running).toBe(false);
  });

  it('builds a custom 90+ ATS resume from a comprehensive Universal Resume in 2-3 passes with zero fabrication', async () => {
    const dir = makeTempDir();
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'phase9-ats90.db'),
      logPath: path.join(dir, 'phase9-ats90.log'),
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%AutoApply 90+ ATS test pdf\n');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    // Offline LLM -> tests deterministic 3-pass Universal Resume refinement engine
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    runtime.profileVault.saveProfile({
      fullName: 'Govind Tiwari',
      email: 'govindtripathi662@gmail.com',
      phone: '+91 98765 43210',
      location: 'Lucknow, India',
      linkedinUrl: 'https://linkedin.com/in/govindtiwari',
      githubUrl: 'https://github.com/govindtiwari',
      headline: 'B.Tech Computer Science Student · Full-Stack TypeScript, React, Node.js & SQL',
      summary:
        'Computer Science student (Class of 2027) building scalable REST APIs, React frontends, SQL databases, and automated CI/CD testing pipelines with Docker and Git.',
      education: [
        {
          id: 'edu-1',
          school: 'Institute of Engineering and Technology, Lucknow',
          degree: 'B.Tech',
          field: 'Computer Science and Engineering',
          startDate: '2023-08',
          endDate: '2027-05',
          gpa: '8.7/10',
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
        targetRoles: ['Software Engineer Intern', 'Full-Stack Developer'],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });

    const skills = [
      'TypeScript',
      'JavaScript',
      'React',
      'Node.js',
      'Express',
      'SQL',
      'PostgreSQL',
      'Tailwind CSS',
      'REST APIs',
      'Git',
      'Docker',
      'Unit Testing',
    ];
    for (const s of skills) {
      await runtime.profileVault.upsertSkill({ name: s, category: 'Framework', years: 1 });
    }

    await runtime.projectVault.createProject({
      title: 'CloudNotes Collaborative Workspace',
      oneLineSummary: 'Real-time TypeScript, React, Node.js, and PostgreSQL study platform.',
      detailedDescription:
        'Built full-stack TypeScript and React web application backed by Node.js REST APIs, PostgreSQL database indexing, Docker containers, and GitHub Actions CI/CD.',
      techStackTags: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Docker', 'REST APIs'],
      metricsImpact: [
        'Engineered real-time collaborative editor serving 450+ active students with 99.8% uptime',
        'Reduced PostgreSQL API response latency by 42% through composite indexing and query batching',
        'Automated 60+ unit and integration tests in CI/CD, cutting regression bugs by 55%',
      ],
    });

    await runtime.projectVault.createProject({
      title: 'DevTrack Issue & Sprint Board',
      oneLineSummary: 'Responsive React, TypeScript, and Express project tracker.',
      detailedDescription:
        'Designed accessible Tailwind CSS UI and Express REST API with role-based auth and SQLite/SQL persistence.',
      techStackTags: ['React', 'TypeScript', 'Express', 'SQL', 'Tailwind CSS', 'Git'],
      metricsImpact: [
        'Shipped 18 reusable React components improving frontend Lighthouse performance score to 98/100',
        'Implemented clean REST API pagination handling 10,000+ task records in under 45ms',
      ],
    });

    const job = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Full-Stack Software Engineer Intern',
      company: 'Horizon DevTools',
      location: 'Remote',
      remoteType: 'remote',
      applyUrl: 'https://horizon.example.com/apply',
      description:
        'We are hiring a Full-Stack Software Engineer Intern to build modern React and TypeScript web applications, Node.js REST APIs, and PostgreSQL SQL queries. Experience with Git, Docker, Tailwind CSS, and unit testing is strongly preferred.',
    });

    const doc = await dispatchIpc(runtime, 'documents:generate', {
      jobId: job.id,
      templateId: 'classic-ats',
      maxIterations: 3,
    });

    expect(doc.atsScore).toBeGreaterThanOrEqual(90);
    expect(doc.truthfulness.passed).toBe(true);
    expect(doc.resumeContent.projects.length).toBeGreaterThanOrEqual(2);
    // Quantified metrics preserved cleanly
    const allBullets = doc.resumeContent.projects.flatMap((p) => p.bullets).join(' ');
    expect(allBullets).toMatch(/450\+|42%|98\/100/);
  });
});
