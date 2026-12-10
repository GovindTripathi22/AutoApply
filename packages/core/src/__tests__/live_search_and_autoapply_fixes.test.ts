import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanHtmlToText,
  extractHttpUrlsFromHtml,
  HnWhoIsHiringConnector,
  matchesLocationQuery,
  sanitizeHttpUrl,
} from '@autoapply/connectors';
import {
  ApplyEngineService,
  createCoreRuntime,
  type ApplyStrategy,
} from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-live-fix-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('URL parsing, Live Search filtering & Auto-Apply rate-limit cooldown fixes', () => {
  it('prevents HTML <p> URL concatenation and prefers Direct ATS links in HN Who Is Hiring', async () => {
    const htmlWithGluedParagraph =
      'PlantingSpace | Remote | Full-Stack Engineer | <a href="https://planting.space">https://planting.space</a><p>We&#x27;re hiring engineers to build TypeScript &amp; React tools.';
    const cleaned = cleanHtmlToText(htmlWithGluedParagraph);
    expect(cleaned).not.toContain("planting.spacewe're");
    expect(cleaned).toContain('https://planting.space');
    expect(sanitizeHttpUrl("https://planting.spacewe're/")).toBeNull();
    expect(sanitizeHttpUrl('https://planting.space/')).toBe('https://planting.space/');

    const urls = extractHttpUrlsFromHtml(htmlWithGluedParagraph);
    expect(urls).toEqual(['https://planting.space/']);

    const mockFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('search_by_date')) {
        return new Response(
          JSON.stringify({
            hits: [{ objectID: '99999', title: 'Ask HN: Who is hiring?', created_at: '2026-12-01T10:00:00Z' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          children: [
            {
              id: 101,
              created_at: '2026-12-02T10:00:00Z',
              text: htmlWithGluedParagraph,
            },
            {
              id: 102,
              created_at: '2026-12-02T11:00:00Z',
              text: 'Uncountable | Full-Stack Engineering<a href="https://www.uncountable.com/hiring/hn">https://www.uncountable.com/hiring/hn</a> | Remote<p>Apply directly at <a href="https://boards.greenhouse.io/uncountable/jobs/42">Greenhouse</a>. React + Python.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const connector = new HnWhoIsHiringConnector();
    const jobs = await connector.fetchNew(null, {
      keywords: 'Full-Stack React',
      fetchFn: mockFetch,
    });

    expect(jobs).toHaveLength(2);
    expect(jobs[0].applyUrl).toBe('https://planting.space/');
    expect(jobs[1].applyUrl).toBe('https://boards.greenhouse.io/uncountable/jobs/42');
    expect(jobs[1].title).not.toContain('https://');
  });

  it('matches location & remote filters accurately and bypasses stale caches when forceFresh is true', async () => {
    expect(matchesLocationQuery('Bengaluru, Karnataka', false, 'India', false)).toBe(true);
    expect(matchesLocationQuery('Remote (Worldwide)', true, 'India', true)).toBe(true);
    expect(matchesLocationQuery('New York, NY', false, 'India', false)).toBe(false);
    expect(matchesLocationQuery('London, UK', false, 'London', true)).toBe(false);

    const dir = makeTempDir();
    const seenHeaders: Array<{ url: string; ifNoneMatch: string | null }> = [];
    const mockFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenHeaders.push({ url, ifNoneMatch: headers.get('If-None-Match') });
      if (url.includes('remotive.com')) {
        if (headers.get('If-None-Match') === '"v1"') {
          return new Response(null, { status: 304 });
        }
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 501,
                url: 'https://remotive.com/remote-jobs/501',
                title: 'Full-Stack React Engineer',
                company_name: 'Orbit Labs',
                candidate_required_location: 'Worldwide',
                publication_date: '2026-12-01T12:00:00Z',
                description: 'TypeScript React Node.js full-stack role.',
                tags: ['react', 'typescript'],
              },
              {
                id: 502,
                url: 'https://remotive.com/remote-jobs/502',
                title: 'US-Only React Engineer',
                company_name: 'US Corp',
                candidate_required_location: 'USA Only',
                publication_date: '2026-12-01T12:00:00Z',
                description: 'TypeScript React role in USA.',
                tags: ['react'],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"v1"' } }
        );
      }
      return new Response(JSON.stringify({ jobs: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'live-search.db'),
      logPath: path.join(dir, 'live-search.log'),
      fetchFn: mockFetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    // First sync caches ETag "v1"
    const first = await runtime.discoveryService.syncNow({
      connectorId: 'remotive',
      keywords: 'React',
      location: 'India',
      remoteOnly: true,
      forceFresh: true,
    });
    expect(first.fetchedCount).toBe(1); // Worldwide matches India+Remote, USA Only filtered out

    // Second sync with forceFresh: true MUST NOT send If-None-Match so it fetches fresh live data
    seenHeaders.length = 0;
    const second = await runtime.discoveryService.syncNow({
      connectorId: 'remotive',
      keywords: 'React',
      location: 'India',
      remoteOnly: true,
      forceFresh: true,
    });
    expect(seenHeaders.every((h) => h.ifNoneMatch === null)).toBe(true);
    expect(second.fetchedCount).toBe(1);
    const prog = runtime.discoveryService.getDiscoveryProgress();
    expect(prog.locationUsed).toBe('India');
    expect(prog.remoteOnlyUsed).toBe(true);
  });

  it('auto-waits cleanly in cooling_down on per-minute rate limits and skips malformed URLs without failing', async () => {
    const dir = makeTempDir();
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'autoapply-cooldown.db'),
      logPath: path.join(dir, 'autoapply-cooldown.log'),
      fetchFn: (async () => new Response('OK', { status: 200 })) as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      maxExternalActionsPerMinute: 2,
      maxExternalActionsPerDay: 25,
      applyDryRun: false,
      applyKillSwitch: false,
    });

    runtime.profileVault.saveProfile({
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1-555-0100',
      location: 'Remote',
      headline: 'Full-Stack TypeScript Engineer',
      summary: 'Builds reliable TypeScript and React systems.',
      education: [
        {
          id: 'edu-1',
          school: 'State University',
          degree: 'B.S.',
          field: 'Computer Science',
          startDate: '2020',
          endDate: '2024',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'Authorized',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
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
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 2 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 2 });
    await runtime.projectVault.createProject({
      title: 'Telemetry Dashboard',
      oneLineSummary: 'Real-time TypeScript & React dashboard.',
      description: 'Built full-stack TypeScript web platform.',
      techStack: ['TypeScript', 'React', 'Node.js'],
      highlights: ['Reduced latency by 40%'],
      featured: true,
    });

    // Seed 3 valid Direct ATS jobs + 1 malformed-URL job
    const j1 = await runtime.discoveryService.createManualJob({
      title: 'Software Engineer 1',
      company: 'Alpha ATS',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://boards.greenhouse.io/alpha/jobs/1',
      description: 'TypeScript and React Software Engineer building web applications.',
    });
    const j2 = await runtime.discoveryService.createManualJob({
      title: 'Software Engineer 2',
      company: 'Beta ATS',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://boards.greenhouse.io/beta/jobs/2',
      description: 'TypeScript and React Software Engineer building web applications.',
    });
    const j3 = await runtime.discoveryService.createManualJob({
      title: 'Software Engineer 3',
      company: 'Gamma ATS',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://boards.greenhouse.io/gamma/jobs/3',
      description: 'TypeScript and React Software Engineer building web applications.',
    });
    const jMalformed = await runtime.discoveryService.createManualJob({
      title: 'Software Engineer Broken URL',
      company: 'BrokenLink Co',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: "https://planting.spacewe're/",
      description: 'TypeScript and React Software Engineer building web applications.',
    });
    for (const j of [j1, j2, j3, jMalformed]) {
      runtime.discoveryService.setJobStatus(j.id, 'eligible');
    }

    let currentMs = Date.parse('2026-12-08T12:00:00.000Z');
    const sawCoolingDown: boolean[] = [];

    const mockStrategy: ApplyStrategy = {
      id: 'ats_form',
      name: 'Mock ATS Strategy',
      canHandle: () => true,
      apply: async () => ({
        status: 'success',
        strategyId: 'ats_form',
        message: 'Submitted cleanly',
        filledFields: { email: 'ada@example.com' },
        answeredQuestions: [],
        screenshots: [],
      }),
    };

    const applyEngine = new ApplyEngineService({
      db: runtime.dbCtx.db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'shots'),
      strategies: [mockStrategy],
      nowFn: () => new Date(currentMs),
      delayFn: async (ms: number) => {
        if (applyEngine.getAutonomousStatus().currentStep === 'cooling_down') {
          sawCoolingDown.push(true);
          currentMs += 61_000;
        } else {
          currentMs += ms;
        }
      },
    });

    applyEngine.startAutonomous({ dryRun: false, pacingMs: 10 });

    for (let i = 0; i < 200; i++) {
      if (!applyEngine.getAutonomousStatus().running) break;
      await new Promise((r) => setTimeout(r, 15));
    }

    const finalStatus = applyEngine.getAutonomousStatus();
    expect(finalStatus.running).toBe(false);
    expect(finalStatus.currentStep).toBe('completed');
    expect(sawCoolingDown.length).toBeGreaterThanOrEqual(1);
    expect(finalStatus.appliedCount).toBe(3);
    expect(finalStatus.skippedCount).toBe(1);
    expect(finalStatus.failedCount).toBe(0);
    expect(finalStatus.processedCount).toBe(4);
  });
});
