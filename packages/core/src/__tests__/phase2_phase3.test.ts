import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCoreRuntime } from '../runtime';
import { evaluateHardFilters } from '../discovery/hardFilter';
import { dispatchIpc } from '../ipcHandler';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p23-'));
}

describe('Phase 2 & 3 Discovery + Matching Engine', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    for (const dir of dirsToClean.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces hard filters for blacklist, remote preference, salary floor, and work authorization', () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'test.db'),
      logPath: path.join(dir, 'app.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    const profile = runtime.profileVault.saveProfile({
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      location: 'San Francisco',
      preferences: {
        workAuthorization: 'Requires H1B visa sponsorship',
        remotePreference: 'remote',
        preferredLocations: ['San Francisco'],
        relocation: false,
        salaryFloor: 130000,
        currency: 'USD',
        blacklistCompanies: ['EvilCorp'],
        blacklistKeywords: ['crypto'],
        targetRoles: ['Senior TypeScript Engineer'],
      },
    });

    const blacklisted = evaluateHardFilters({
      job: {
        title: 'Senior TypeScript Engineer',
        company: 'EvilCorp Technologies',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: 'Build TypeScript services.',
        salaryMin: 150000,
        salaryMax: 180000,
        salaryCurrency: 'USD',
      },
      profile,
      skills: [],
    });
    expect(blacklisted.passed).toBe(false);
    expect(blacklisted.reasons[0]).toContain('blacklist');

    const onsiteAndLowPay = evaluateHardFilters({
      job: {
        title: 'Backend Crypto Engineer',
        company: 'GoodCo',
        location: 'Austin, TX',
        remoteFlag: false,
        remoteType: 'onsite',
        description: 'No visa sponsorship. Build web3 tooling.',
        salaryMin: 90000,
        salaryMax: 110000,
        salaryCurrency: 'USD',
      },
      profile,
      skills: [],
    });
    expect(onsiteAndLowPay.passed).toBe(false);
    expect(onsiteAndLowPay.reasons.length).toBeGreaterThanOrEqual(4);

    runtime.dbCtx.close();
  });

  it('deduplicates across connectors, marks 404 jobs closed, and guards against applying to closed jobs', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);

    let remoteReturn404 = false;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('boards-api.greenhouse.io/v1/boards/linear')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 101,
                title: 'Senior TypeScript Engineer',
                absolute_url: 'https://boards.greenhouse.io/linear/jobs/101',
                location: { name: 'Remote' },
                content: '<p>TypeScript, React, SQLite, Electron</p>',
              },
            ],
          })
        );
      }
      if (url.includes('remoteok.com/api')) {
        return new Response(
          JSON.stringify([
            {
              id: 'rok-101',
              position: 'Senior TypeScript Engineer',
              company: 'Linear',
              location: 'Remote',
              url: 'https://remoteok.com/remote-jobs/linear-101',
              description: 'Duplicate cross-source posting',
            },
          ])
        );
      }
      if (url.includes('boards.greenhouse.io/linear/jobs/101')) {
        return new Response(remoteReturn404 ? 'Not Found' : '<html>Open role</html>', {
          status: remoteReturn404 ? 404 : 200,
        });
      }
      return new Response('', { status: 404 });
    };

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'test.db'),
      logPath: path.join(dir, 'app.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      fetchFn: mockFetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.discoveryService.upsertCompany({
      companyName: 'Linear',
      atsType: 'greenhouse',
      slug: 'linear',
    });

    await runtime.discoveryService.syncNow({ connectorId: 'greenhouse', keywords: 'TypeScript' });
    const rokSummary = await runtime.discoveryService.syncNow({
      connectorId: 'remoteok',
      keywords: 'TypeScript',
    });

    expect(rokSummary.dedupedCount).toBe(1);
    const jobs = runtime.discoveryService.listJobs();
    expect(jobs).toHaveLength(1);

    await runtime.discoveryService.assertJobStillOpen(jobs[0].id);

    remoteReturn404 = true;
    await expect(runtime.discoveryService.assertJobStillOpen(jobs[0].id)).rejects.toThrow(/closed/i);

    const closedList = runtime.discoveryService.listJobs({ status: 'closed', includeClosed: true });
    expect(closedList).toHaveLength(1);
    expect(closedList[0].status).toBe('closed');

    runtime.dbCtx.close();
  });

  it('computes 0-100 match scores, diverse 3-4 project selection, eligibility routing, and stale rescoring', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'test.db'),
      logPath: path.join(dir, 'app.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.profileVault.saveProfile({
      fullName: 'Govind Tripathi',
      email: 'govind@example.com',
      headline: 'Senior Full-Stack & AI Engineer',
      summary: '5+ years building TypeScript, React, Electron, SQLite, Playwright, and RAG AI tools.',
      experience: [
        {
          id: 'exp-1',
          company: 'LocalLabs',
          title: 'Senior Software Engineer',
          location: 'Remote',
          startDate: '2021',
          endDate: '2026',
          current: true,
          bullets: ['Architected TypeScript + React + SQLite + Playwright automation'],
        },
      ],
      preferences: {
        remotePreference: 'remote',
        targetRoles: ['Senior Full-Stack Engineer', 'TypeScript Engineer'],
        preferredLocations: ['Remote'],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });

    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 5 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 5 });
    await runtime.profileVault.upsertSkill({ name: 'SQLite', category: 'Database', years: 4 });
    await runtime.profileVault.upsertSkill({ name: 'Playwright', category: 'Tools', years: 3 });

    // 5 projects including near-duplicate clones and distinct domains + featured flag
    await runtime.projectVault.createProject({
      title: 'AutoApply Local Engine',
      oneLineSummary: 'Local-first Electron + SQLite + Playwright job automation workspace',
      detailedDescription: 'Built with TypeScript, React, Drizzle SQLite, and Playwright.',
      problem: 'Manual ATS applications waste hours',
      solution: 'Automated discovery and matching locally',
      techStackTags: ['TypeScript', 'React', 'SQLite', 'Playwright'],
      domainTags: ['fullstack', 'AI'],
      role: 'Creator',
      metricsImpact: ['75% faster job tailoring'],
      githubUrl: 'https://github.com/example/autoapply',
      demoUrl: '',
      startDate: '2025',
      endDate: '2026',
      featured: true,
    });
    await runtime.projectVault.createProject({
      title: 'AutoApply Desktop Clone A',
      oneLineSummary: 'Similar TypeScript React SQLite Playwright clone',
      detailedDescription: 'TypeScript React SQLite Playwright',
      problem: 'Automation',
      solution: 'Automation',
      techStackTags: ['TypeScript', 'React', 'SQLite', 'Playwright'],
      domainTags: ['fullstack', 'AI'],
      role: 'Author',
      metricsImpact: [],
      githubUrl: '',
      demoUrl: '',
      startDate: '2025',
      endDate: '2025',
      featured: false,
    });
    await runtime.projectVault.createProject({
      title: 'Cloud Telemetry Pipeline',
      oneLineSummary: 'Distributed Go + Docker observability pipeline',
      detailedDescription: 'High-throughput telemetry ingestion with Docker and PostgreSQL.',
      problem: 'Slow metric ingestion',
      solution: 'Streamed events in Go + Docker',
      techStackTags: ['Go', 'Docker', 'PostgreSQL', 'TypeScript'],
      domainTags: ['DevOps', 'backend'],
      role: 'Lead',
      metricsImpact: ['10x event throughput'],
      githubUrl: '',
      demoUrl: '',
      startDate: '2024',
      endDate: '2025',
      featured: true,
    });
    await runtime.projectVault.createProject({
      title: 'RAG Resume Grounding Service',
      oneLineSummary: 'Python + LLM semantic vector retrieval for factual verification',
      detailedDescription: 'Embedding search preventing hallucinations in generated drafts.',
      problem: 'LLM hallucinations',
      solution: 'Vector grounding check',
      techStackTags: ['Python', 'LLM', 'RAG', 'TypeScript'],
      domainTags: ['ML', 'AI'],
      role: 'Engineer',
      metricsImpact: ['Zero fabricated claims'],
      githubUrl: '',
      demoUrl: '',
      startDate: '2024',
      endDate: '2025',
      featured: false,
    });

    const strongJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Senior Full-Stack Engineer',
      company: 'Raycast',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://raycast.com/jobs/senior-fullstack',
      description:
        'We need 4+ years of TypeScript, React, SQLite, and Playwright experience to build fast desktop tools.',
    });

    expect(strongJob.matchScore).toBeGreaterThanOrEqual(70);
    expect(strongJob.status).toBe('eligible');
    expect(strongJob.matchResult?.matchedSkills).toContain('TypeScript');
    expect(strongJob.matchResult?.selectedProjects.length).toBeLessThanOrEqual(4);
    expect(strongJob.matchResult?.selectedProjects[0].featured).toBe(true);

    // Job with red flag and weak skill overlap
    const flaggedJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Mainframe COBOL Specialist',
      company: 'LegacyBank',
      location: 'On-site New York',
      remoteFlag: false,
      applyUrl: 'https://legacybank.example/cobol',
      description:
        'Requires active security clearance (TS/SCI) and 12+ years of Rust, Kubernetes, and Java.',
    });
    expect(flaggedJob.matchResult?.redFlags.length).toBeGreaterThanOrEqual(1);
    expect(flaggedJob.status).toBe('skipped');

    // Profile mutation marks matches stale and rescore refreshes them
    await dispatchIpc(runtime, 'skills:upsert', {
      name: 'Node.js',
      category: 'Framework',
      years: 4,
    });
    const cachedAfterMutation = runtime.matchingEngine.getCachedMatch(strongJob.id);
    expect(cachedAfterMutation?.stale).toBe(true);

    const rescoreStats = await dispatchIpc(runtime, 'matching:rescoreAll', {
      onlyStaleOrUnscored: true,
    });
    expect(rescoreStats.scoredCount).toBe(2);
    expect(runtime.matchingEngine.getCachedMatch(strongJob.id)?.stale).toBe(false);

    runtime.dbCtx.close();
  });
});
