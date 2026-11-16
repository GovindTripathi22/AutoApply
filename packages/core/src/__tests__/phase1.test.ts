import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeLocalDeterministicEmbedding,
  cosineSimilarity,
  createCoreRuntime,
  dispatchIpc,
  draftProjectFromGitHub,
  fetchGitHubRepos,
  parseResumeWithLlm,
  type LlmProvider,
} from '@autoapply/core';

const tempDirs: string[] = [];

function createTestRuntime() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p1-'));
  tempDirs.push(dir);
  return createCoreRuntime({
    dbPath: path.join(dir, 'vault.db'),
    logPath: path.join(dir, 'vault.log'),
    vaultKeyPath: path.join(dir, 'vault.key'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 1 Profile & Project Vault', () => {
  it('persists full CandidateProfile, Skills + embeddings, and Preferences', async () => {
    const runtime = createTestRuntime();

    const saved = await dispatchIpc(runtime, 'profile:save', {
      fullName: 'Asha Rao',
      email: 'asha@example.com',
      phone: '+91-9000000000',
      location: 'Bengaluru, India',
      headline: 'Senior Distributed Systems Engineer',
      summary: 'Built low-latency ingestion services.',
      linkedinUrl: 'https://linkedin.com/in/asharao',
      githubUrl: 'https://github.com/asharao',
      portfolioUrl: 'https://asharao.dev',
      otherLinks: [],
      education: [
        {
          id: 'e1',
          school: 'NIT Surathkal',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2017',
          endDate: '2021',
          gpa: '8.9',
        },
      ],
      experience: [
        {
          id: 'x1',
          company: 'Acme Cloud',
          title: 'Backend Engineer',
          location: 'Bengaluru',
          startDate: '2021-07',
          endDate: '',
          current: true,
          bullets: ['Reduced API p99 latency by 38%'],
        },
      ],
      certifications: [],
      achievements: [],
      languages: [{ id: 'l1', name: 'English', proficiency: 'Native' }],
      preferences: {
        workAuthorization: 'Authorized in India',
        noticePeriod: '30 days',
        currentCtc: '24 LPA',
        expectedCtc: '34 LPA',
        salaryFloor: 2800000,
        currency: 'INR',
        preferredLocations: ['Bengaluru', 'Remote'],
        relocation: true,
        remotePreference: 'hybrid',
        targetRoles: ['Staff Backend Engineer'],
        blacklistCompanies: ['SpamCorp'],
        blacklistKeywords: ['unpaid'],
      },
    });

    expect(saved.fullName).toBe('Asha Rao');
    expect(saved.preferences.salaryFloor).toBe(2800000);
    expect(saved.preferences.blacklistCompanies).toEqual(['SpamCorp']);

    const skill = await dispatchIpc(runtime, 'skills:upsert', {
      name: 'Rust',
      category: 'Language',
      years: 4,
    });
    expect(skill.hasEmbedding).toBe(true);
    expect(skill.years).toBe(4);

    const fetched = await dispatchIpc(runtime, 'profile:get');
    expect(fetched.experience[0].company).toBe('Acme Cloud');

    runtime.dbCtx.close();
  });

  it('supports Project Vault CRUD, search, domain/featured filters, and semantic retrieval', async () => {
    const runtime = createTestRuntime();

    const p1 = await dispatchIpc(runtime, 'projects:create', {
      title: 'Edge SQLite Sync Engine',
      oneLineSummary: 'CRDT replication layer for offline Electron apps',
      detailedDescription: 'Built conflict-free WAL replication over WebSockets.',
      problem: 'Offline desktop clients conflicted on concurrent edits.',
      solution: 'Hybrid logical clock CRDT merge with Drizzle SQLite.',
      techStackTags: ['TypeScript', 'SQLite', 'Electron'],
      domainTags: ['fullstack', 'systems'],
      role: 'Creator',
      metricsImpact: ['Synced 10k rows in under 120ms'],
      githubUrl: 'https://github.com/example/sync',
      demoUrl: '',
      startDate: '2025-01',
      endDate: '2025-06',
      featured: true,
      sourceType: 'manual',
    });

    const p2 = await dispatchIpc(runtime, 'projects:create', {
      title: 'Clinical RAG Pipeline',
      oneLineSummary: 'Document chunking and semantic search for medical PDFs',
      detailedDescription: 'Vector indexing over clinical guidelines.',
      problem: 'Doctors spent 20 minutes searching static PDFs.',
      solution: 'Indexed embeddings with citation grounding.',
      techStackTags: ['Python', 'FAISS'],
      domainTags: ['AI', 'ML'],
      role: 'ML Engineer',
      metricsImpact: ['Cut lookup latency from 20m to 4s'],
      githubUrl: '',
      demoUrl: '',
      startDate: '2024-05',
      endDate: '2024-11',
      featured: false,
      sourceType: 'manual',
    });

    expect(p1.hasEmbedding).toBe(true);
    expect(p2.hasEmbedding).toBe(true);

    const featured = await dispatchIpc(runtime, 'projects:list', { featuredOnly: true });
    expect(featured.projects).toHaveLength(1);
    expect(featured.projects[0].title).toBe('Edge SQLite Sync Engine');

    const aiFiltered = await dispatchIpc(runtime, 'projects:list', { domain: 'AI' });
    expect(aiFiltered.projects).toHaveLength(1);
    expect(aiFiltered.projects[0].id).toBe(p2.id);

    const semantic = await dispatchIpc(runtime, 'embeddings:search', {
      query: 'offline SQLite CRDT Electron sync',
      entityType: 'project',
      limit: 5,
    });
    expect(semantic.results[0].entityId).toBe(p1.id);
    expect(semantic.results[0].score).toBeGreaterThan(0);

    await dispatchIpc(runtime, 'projects:delete', { id: p2.id });
    const afterDelete = await dispatchIpc(runtime, 'projects:list');
    expect(afterDelete.projects).toHaveLength(1);

    runtime.dbCtx.close();
  });

  it('computes deterministic local embeddings with higher similarity for related terms', () => {
    const a = computeLocalDeterministicEmbedding('TypeScript SQLite Electron desktop');
    const b = computeLocalDeterministicEmbedding('Electron SQLite TypeScript app');
    const c = computeLocalDeterministicEmbedding('Kubernetes Terraform AWS Helm');

    expect(cosineSimilarity(a, b)).toBeGreaterThan(cosineSimilarity(a, c));
  });

  it('seeds starter Answer Bank templates and supports CRUD', async () => {
    const runtime = createTestRuntime();

    const initial = await dispatchIpc(runtime, 'answerBank:list');
    expect(initial.entries.length).toBeGreaterThanOrEqual(4);

    const created = await dispatchIpc(runtime, 'answerBank:create', {
      question: 'Why remote work?',
      category: 'custom',
      answer: 'I work most effectively with asynchronous documentation and deep focus blocks.',
      tags: ['remote', 'async'],
    });
    expect(created.question).toBe('Why remote work?');

    const updated = await dispatchIpc(runtime, 'answerBank:update', {
      id: created.id,
      patch: { answer: 'Updated remote collaboration answer.' },
    });
    expect(updated.answer).toBe('Updated remote collaboration answer.');

    await dispatchIpc(runtime, 'answerBank:delete', { id: created.id });
    const filtered = await dispatchIpc(runtime, 'answerBank:list', { search: 'Why remote work' });
    expect(filtered.entries).toHaveLength(0);

    runtime.dbCtx.close();
  });

  it('parses text resume via LLM with strict schema validation', async () => {
    const mockProvider: LlmProvider = {
      id: 'ollama',
      displayName: 'Mock',
      async generate(_prompt, schema) {
        const payload = {
          fullName: 'Dev Patel',
          email: 'dev@example.com',
          phone: '',
          location: 'Austin, TX',
          headline: 'Full-Stack Developer',
          summary: '',
          linkedinUrl: '',
          githubUrl: '',
          portfolioUrl: '',
          skills: [{ name: 'TypeScript', category: 'Language', years: 3 }],
          education: [],
          experience: [],
          certifications: [],
          achievements: [],
          languages: [],
          projects: [],
        };
        const parsed = (schema ? schema.parse(payload) : undefined) as typeof payload | undefined;
        return {
          provider: 'ollama',
          model: 'llama3.2',
          text: JSON.stringify(payload),
          parsed: parsed as never,
          attempts: 1,
          latencyMs: 5,
        };
      },
      async embed() {
        return { provider: 'ollama', model: 'nomic', dimensions: 2, vector: [1, 0], attempts: 1, latencyMs: 1 };
      },
      async testConnection() {
        return { provider: 'ollama', ok: true, latencyMs: 1, model: 'llama3.2', message: 'ok' };
      },
    };

    const resumeText = 'Dev Patel\ndev@example.com\nAustin, TX\nFull-Stack Developer with 3 years of TypeScript.';
    const res = await parseResumeWithLlm({
      fileName: 'resume.txt',
      mimeType: 'text/plain',
      base64Content: Buffer.from(resumeText, 'utf8').toString('base64'),
      provider: mockProvider,
    });

    expect(res.draft.fullName).toBe('Dev Patel');
    expect(res.draft.skills[0].name).toBe('TypeScript');
  });

  it('fetches GitHub repos and drafts a grounded Project entry from README', async () => {
    const readmeContent = '# FastQueue\nA zero-dependency TypeScript task queue achieving 50,000 jobs/sec.';
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/users/octocat/repos')) {
        return new Response(
          JSON.stringify([
            {
              name: 'fastqueue',
              full_name: 'octocat/fastqueue',
              description: 'Zero-dep TS queue',
              html_url: 'https://github.com/octocat/fastqueue',
              homepage: '',
              language: 'TypeScript',
              topics: ['queue', 'typescript'],
              stargazers_count: 42,
              updated_at: '2026-01-01T00:00:00Z',
              default_branch: 'main',
            },
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith('/repos/octocat/fastqueue')) {
        return new Response(
          JSON.stringify({
            name: 'fastqueue',
            full_name: 'octocat/fastqueue',
            description: 'Zero-dep TS queue',
            html_url: 'https://github.com/octocat/fastqueue',
            homepage: '',
            language: 'TypeScript',
            topics: ['queue'],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/repos/octocat/fastqueue/readme')) {
        return new Response(
          JSON.stringify({
            encoding: 'base64',
            content: Buffer.from(readmeContent, 'utf8').toString('base64'),
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const repos = await fetchGitHubRepos('octocat', mockFetch as typeof fetch);
    expect(repos).toHaveLength(1);
    expect(repos[0].name).toBe('fastqueue');

    const mockProvider: LlmProvider = {
      id: 'gemini',
      displayName: 'Mock',
      async generate(_prompt, schema) {
        const payload = {
          title: 'FastQueue',
          oneLineSummary: 'Zero-dependency TypeScript task queue',
          detailedDescription: 'Lightweight task queue built in TypeScript.',
          problem: 'Heavy broker dependencies for single-node apps.',
          solution: 'In-memory ring buffer scheduler.',
          techStackTags: ['TypeScript'],
          domainTags: ['backend'],
          role: 'Author',
          metricsImpact: ['Achieved 50,000 jobs/sec'],
          githubUrl: 'https://github.com/octocat/fastqueue',
          demoUrl: '',
          startDate: '',
          endDate: '',
          featured: false,
          sourceType: 'github',
        };
        const parsed = (schema ? schema.parse(payload) : undefined) as typeof payload | undefined;
        return {
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          text: JSON.stringify(payload),
          parsed: parsed as never,
          attempts: 1,
          latencyMs: 10,
        };
      },
      async embed() {
        return { provider: 'gemini', model: 'gemini-embedding-2', dimensions: 2, vector: [1, 0], attempts: 1, latencyMs: 1 };
      },
      async testConnection() {
        return { provider: 'gemini', ok: true, latencyMs: 1, model: 'gemini-4-hydrogen', message: 'ok' };
      },
    };

    const drafted = await draftProjectFromGitHub({
      username: 'octocat',
      repoName: 'fastqueue',
      provider: mockProvider,
      fetchFn: mockFetch as typeof fetch,
    });

    expect(drafted.readmeFound).toBe(true);
    expect(drafted.draft.title).toBe('FastQueue');
    expect(drafted.draft.metricsImpact).toContain('Achieved 50,000 jobs/sec');
  });
});
