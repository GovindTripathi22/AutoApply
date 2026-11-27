import fs from 'fs';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { conditionalFetch } from '@autoapply/connectors';
import { createServerApp } from '../../../../server';
import { startFakeLlmServer } from '../../../../scripts/fake-llm';

async function startTestApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p6-e2e-'));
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

describe('Phase 6: IPC Contract Integration, SSRF Redirect Guard & Offline E2E', () => {
  it('blocks SSRF redirects to loopback/private addresses in conditionalFetch', async () => {
    await expect(
      conditionalFetch('https://public.example.com/start', {
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1:8080/internal-metadata' },
          }),
      })
    ).rejects.toThrow(/restricted host/i);

    await expect(
      conditionalFetch('https://public.example.com/start', {
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          }),
      })
    ).rejects.toThrow(/restricted host/i);
  });

  it('validates invalid IPC inputs with 400 and runs a complete offline E2E user journey', async () => {
    const fakeLlm = await startFakeLlmServer();
    const app = await startTestApp();

    let sessionCookie = '';
    const invokeHttp = async <T = unknown>(
      channel: string,
      input?: unknown
    ): Promise<{ status: number; body: { ok: boolean; data?: T; error?: string } }> => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionCookie) headers.Cookie = sessionCookie;
      const res = await fetch(`${app.baseUrl}/api/ipc`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input === undefined ? { channel } : { channel, input }),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie && setCookie.includes('aa_session=')) {
        sessionCookie = setCookie.split(';')[0];
      }
      const body = (await res.json()) as { ok: boolean; data?: T; error?: string };
      return { status: res.status, body };
    };

    try {
      // 1. Register owner account via HTTP IPC (sets HttpOnly cookie)
      const reg = await invokeHttp<{ user: { email: string } }>('auth:register', {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        password: 'StrongPassword123!',
      });
      expect(reg.status).toBe(200);
      expect(reg.body.ok).toBe(true);
      expect(sessionCookie).toContain('aa_session=');

      // 2. Invalid input returns 400 (never 500)
      const invalidSettings = await invokeHttp('settings:update', {
        fastPollMinutes: 9999,
      });
      expect(invalidSettings.status).toBe(400);
      expect(invalidSettings.body.ok).toBe(false);

      const unknownChannel = await invokeHttp('nonexistent:channel', {});
      expect(unknownChannel.status).toBe(404);

      // 3. Configure Ollama provider pointing at local fake-llm & verify testConnection
      const updateRes = await invokeHttp('settings:update', {
        activeProvider: 'ollama',
        ollamaBaseUrl: fakeLlm.baseUrl,
        ollamaModel: 'llama3.2:latest',
        ollamaEmbedModel: 'nomic-embed-text:latest',
        onboardingCompleted: true,
      });
      expect(updateRes.status).toBe(200);

      const testConn = await invokeHttp<{ ok: boolean }>('llm:testConnection', {
        provider: 'ollama',
        ollamaBaseUrl: fakeLlm.baseUrl,
        model: 'llama3.2:latest',
      });
      expect(testConn.status).toBe(200);
      expect(testConn.body.data?.ok).toBe(true);
      expect(fakeLlm.requestCount()).toBeGreaterThan(0);

      // 4. Parse sample resume text & save profile + skills + project
      const sampleResume = [
        'Ada Lovelace',
        'ada@example.com | +1-555-0199 | San Francisco, CA',
        'Senior Full-Stack TypeScript Engineer',
        'SUMMARY',
        'Built scalable TypeScript, React, Node.js, and SQLite web platforms serving 50,000 users.',
        'SKILLS',
        'TypeScript, React, Node.js, SQLite, Playwright, Docker',
        'EXPERIENCE',
        'Analytical Systems — Senior Software Engineer (2022-03 - 2026-01)',
        '- Reduced p95 API latency by 45% across 12 microservices using TypeScript and SQLite WAL.',
        '- Automated end-to-end QA pipelines with Playwright, cutting release regressions by 60%.',
        'EDUCATION',
        'University of London — B.S. Computer Science (2016 - 2020)',
      ].join('\n');

      const parsed = await invokeHttp<{ draft: { fullName: string; skills: Array<{ name: string }> } }>(
        'resume:parse',
        {
          fileName: 'ada_resume.txt',
          mimeType: 'text/plain',
          base64Content: Buffer.from(sampleResume, 'utf8').toString('base64'),
        }
      );
      expect(parsed.status).toBe(200);
      expect(parsed.body.data?.draft.fullName).toMatch(/Ada/i);

      const savedProfile = await invokeHttp('profile:save', {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '+1-555-0199',
        location: 'San Francisco, CA',
        headline: 'Senior Full-Stack TypeScript Engineer',
        summary: 'Built scalable TypeScript, React, Node.js, and SQLite web platforms.',
        linkedinUrl: 'https://linkedin.com/in/ada-lovelace',
        githubUrl: 'https://github.com/ada-lovelace',
        portfolioUrl: 'https://ada.dev',
        experience: [
          {
            id: 'exp-1',
            company: 'Analytical Systems',
            title: 'Senior Software Engineer',
            location: 'San Francisco, CA',
            startDate: '2022-03',
            endDate: '2026-01',
            current: false,
            bullets: [
              'Reduced p95 API latency by 45% across 12 microservices using TypeScript and SQLite WAL.',
              'Automated end-to-end QA pipelines with Playwright, cutting release regressions by 60%.',
            ],
          },
        ],
        education: [
          {
            id: 'edu-1',
            school: 'University of London',
            degree: 'B.S.',
            field: 'Computer Science',
            startDate: '2016-09',
            endDate: '2020-06',
          },
        ],
        preferences: {
          noticePeriod: '2 weeks',
          expectedCtc: '175000 USD',
          relocation: false,
          remotePreference: 'remote',
          targetRoles: ['Senior Full-Stack Engineer', 'Senior TypeScript Engineer'],
        },
      });
      expect(savedProfile.status).toBe(200);

      for (const skillName of ['TypeScript', 'React', 'Node.js', 'SQLite', 'Playwright']) {
        const sk = await invokeHttp('skills:upsert', {
          name: skillName,
          category: 'Language',
          years: 5,
        });
        expect(sk.status).toBe(200);
      }

      // 5. Add a manual job and score it
      const createdJob = await invokeHttp<{ id: number }>('jobs:createManual', {
        title: 'Senior TypeScript Engineer',
        company: 'Orbit Labs',
        location: 'Remote',
        remoteFlag: true,
        applyUrl: 'https://orbitlabs.example.com/careers/ts-engineer',
        description:
          'We need a Senior TypeScript Engineer experienced in React, Node.js, SQLite, and Playwright to build fast developer tools.',
      });
      expect(createdJob.status).toBe(200);
      const jobId = createdJob.body.data!.id;

      const matchRes = await invokeHttp<{ score: number; status: string }>('matching:scoreJob', {
        jobId,
      });
      expect(matchRes.status).toBe(200);
      expect(matchRes.body.data!.score).toBeGreaterThanOrEqual(50);

      // 6. Generate tailored resume + cover letter PDFs via real headless Chromium
      const docRes = await invokeHttp<{
        id: number;
        atsScore: number;
        resumePdfPath: string;
        truthfulness: { passed: boolean };
      }>('documents:generate', {
        jobId,
        templateId: 'classic-ats',
        maxIterations: 1,
      });
      expect(docRes.status).toBe(200);
      expect(docRes.body.ok).toBe(true);
      const versionId = docRes.body.data!.id;
      expect(docRes.body.data!.truthfulness.passed).toBe(true);
      expect(fs.existsSync(docRes.body.data!.resumePdfPath)).toBe(true);

      // Instant HTML preview in another template
      const previewRes = await invokeHttp<{ resumeHtml: string; coverLetterHtml: string }>(
        'documents:renderPreviewHtml',
        { versionId, templateId: 'modern-ats' }
      );
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.data!.resumeHtml).toContain('Ada Lovelace');

      // 7. Approve version + enqueue + check autopilot & read-only IPC contracts
      const approved = await invokeHttp('documents:approveVersion', { versionId });
      expect(approved.status).toBe(200);

      const enqueued = await invokeHttp<{ id: number }>('apply:enqueue', {
        jobId,
        documentVersionId: versionId,
        mode: 'auto',
        dryRun: true,
        priority: 90,
      });
      expect(enqueued.status).toBe(200);

      // 8. Ingest manual interview email & verify classification
      const ingested = await invokeHttp<{
        classification: string;
        subject: string;
      }>('inbox:ingestEmail', {
        fromEmail: 'recruiting@orbitlabs.example.com',
        fromName: 'Orbit Recruiting',
        subject: 'Interview invitation — Senior TypeScript Engineer at Orbit Labs',
        bodyText:
          'Hi Ada, we loved your application for Senior TypeScript Engineer at Orbit Labs and would like to schedule a technical interview next Tuesday at 2 PM.',
      });
      expect(ingested.status).toBe(200);
      expect(ingested.body.data!.classification).toBe('interview_invite');

      // 9. Sweep core read-only channels to verify contract output schemas + zero 5xx
      const readOnlyChannels = [
        'settings:get',
        'db:stats',
        'setup:getStatus',
        'profile:get',
        'skills:list',
        'projects:list',
        'jobs:list',
        'apply:listQueue',
        'apply:getAutonomousStatus',
        'autopilot:getStatus',
        'autopilot:listTasks',
        'inbox:listEmails',
        'notifications:list',
        'logs:list',
        'applications:exportCsv',
      ];
      for (const ch of readOnlyChannels) {
        const r = await invokeHttp(ch);
        expect(r.status, `Channel ${ch} should return 200`).toBe(200);
        expect(r.body.ok, `Channel ${ch} should be ok`).toBe(true);
      }
    } finally {
      await app.close();
      await fakeLlm.close();
    }
  }, 30_000);
});
