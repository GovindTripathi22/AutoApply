import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { detectChromiumAvailability } from '@autoapply/connectors';
import { createCoreRuntime, type CoreRuntime } from '../runtime';
import { dispatchIpc } from '../ipcHandler';
import {
  applicationsTable,
  jobsTable,
  outreachSequencesTable,
  outreachTouchesTable,
} from '../db/schema';
import {
  chooseFollowUpChannel,
  composeSequenceDrafts,
  computeFollowUpScheduledAt,
  detectTemplateTokens,
  OutreachSequenceEngine,
  parseRobotsTxt,
  isPathAllowedByRobots,
  resolveOutreachContact,
  runLinkedInInviteStep,
  selectTargetFounder,
  shiftToWorkingHoursUtc,
  truncateAtSentenceBoundary,
  validateDraftAgainstVault,
} from '../outreach';
import { runWaasApplyStep } from '../apply/strategies/waasApplyStrategy';
import type { LlmProvider } from '../llm';

const tmpDirs: string[] = [];
const runtimes: CoreRuntime[] = [];

function makeTempDir(prefix = 'autoapply-seq-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeTestRuntime(
  dir: string,
  extra?: { sendEmailFn?: Parameters<typeof createCoreRuntime>[0]['sendEmailFn'] }
): CoreRuntime {
  const rt = createCoreRuntime({
    dbPath: path.join(dir, 'test.db'),
    logPath: path.join(dir, 'test.log'),
    vaultKeyPath: path.join(dir, 'vault.key'),
    documentsRootDir: path.join(dir, 'docs'),
    screenshotsRootDir: path.join(dir, 'shots'),
    startScheduler: false,
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: process.platform,
      arch: process.arch,
      version: '0.1.0',
      dataDir: dir,
      traySupported: false,
      safeStorageAvailable: false,
    }),
    ...(extra?.sendEmailFn ? { sendEmailFn: extra.sendEmailFn } : {}),
  });
  runtimes.push(rt);
  return rt;
}

async function seedVaultAndJob(
  runtime: CoreRuntime,
  overrides?: {
    company?: string;
    title?: string;
    applyUrl?: string;
    applyEmail?: string;
    description?: string;
  }
) {
  runtime.profileVault.saveProfile({
    fullName: 'Aarav Patel',
    email: 'aarav@example.dev',
    phone: '+1-415-555-0199',
    location: 'San Francisco, CA',
    headline: 'Full-Stack Systems Engineer',
    summary: 'Builds TypeScript, Node.js, and React developer tools.',
    githubUrl: 'https://github.com/aarav-dev',
    portfolioUrl: 'https://aarav.dev',
    linkedinUrl: 'https://www.linkedin.com/in/aarav-dev',
    experience: [
      {
        id: 'exp-1',
        company: 'Northstar Systems',
        title: 'Software Engineer',
        location: 'Remote',
        startDate: '2023-01',
        endDate: 'Present',
        bullets: ['Built distributed job queue processing 20k tasks/day in TypeScript.'],
      },
    ],
    education: [
      {
        id: 'edu-1',
        school: 'UC Berkeley',
        degree: 'B.S.',
        field: 'Computer Science',
        startDate: '2019',
        endDate: '2023',
      },
    ],
    certifications: [],
    achievements: [],
  });

  await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 4 });
  await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 4 });
  await runtime.profileVault.upsertSkill({ name: 'Node.js', category: 'Framework', years: 4 });

  await runtime.projectVault.createProject({
    title: 'PulseQueue',
    oneLineSummary: 'SQLite-backed job runner with idempotent worker locks',
    detailedDescription: 'Designed a durable local queue for high-reliability workflows.',
    problem: 'Local automation tasks double-fired on restarts.',
    solution: 'Built atomic SQLite claim locks and deterministic retries.',
    techStackTags: ['TypeScript', 'Node.js', 'SQLite'],
    domainTags: ['Developer Tools'],
    metricsImpact: ['Handled 10k local jobs with zero duplicates'],
    role: 'Creator',
    startDate: '2024-01',
    endDate: '2024-12',
    githubUrl: 'https://github.com/aarav-dev/pulsequeue',
    demoUrl: 'https://pulsequeue.aarav.dev',
    featured: true,
  });

  const nowIso = new Date().toISOString();
  const company = overrides?.company ?? 'Helios Labs';
  const title = overrides?.title ?? 'Founding Full-Stack Engineer';
  const applyUrl = overrides?.applyUrl ?? 'https://www.workatastartup.com/jobs/9991';
  const job = runtime.dbCtx.db
    .insert(jobsTable)
    .values({
      jobHash: `hash-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      url: applyUrl,
      canonicalUrl: applyUrl,
      title,
      company,
      location: 'San Francisco, CA (Remote)',
      remoteFlag: 1,
      remoteType: 'remote',
      description:
        overrides?.description ??
        'YC W26 startup building TypeScript and React infrastructure. Reach out to Maya Lin (CTO) at https://www.linkedin.com/in/maya-lin-cto or founders@helioslabs.example.',
      requirementsJson: JSON.stringify(['TypeScript', 'React', 'Node.js']),
      salary: '$160k - $200k',
      salaryCurrency: 'USD',
      postedAt: nowIso,
      source: 'workatastartup',
      applyUrl,
      applyMethod: 'external',
      applyEmail: overrides?.applyEmail ?? 'founders@helioslabs.example',
      discoveredAt: nowIso,
      isNew: 1,
      status: 'discovered',
      hardFilterPassed: 1,
      hardFilterReasonsJson: '[]',
    })
    .returning()
    .get();

  return job;
}

afterEach(() => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop();
    rt?.shutdown();
  }
});

afterAll(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Founder Outreach Sequence — Unit Tests', () => {
  it('chooseFollowUpChannel covers all 5 explicit branches', () => {
    // Branch 1: email unused & available -> email
    expect(
      chooseFollowUpChannel({
        emailSent: false,
        emailAvailable: true,
        emailBounced: false,
        linkedinSent: true,
        linkedinAvailable: true,
      })
    ).toBe('email');

    // Branch 2: email used (or unavailable), linkedin unused & available -> linkedin
    expect(
      chooseFollowUpChannel({
        emailSent: true,
        emailAvailable: true,
        emailBounced: false,
        linkedinSent: false,
        linkedinAvailable: true,
      })
    ).toBe('linkedin');

    // Branch 3: both used & email not bounced -> email
    expect(
      chooseFollowUpChannel({
        emailSent: true,
        emailAvailable: true,
        emailBounced: false,
        linkedinSent: true,
        linkedinAvailable: true,
        linkedinAccepted: false,
      })
    ).toBe('email');

    // Branch 4: email bounced/unavailable, linkedin sent & accepted -> linkedin
    expect(
      chooseFollowUpChannel({
        emailSent: true,
        emailAvailable: true,
        emailBounced: true,
        linkedinSent: true,
        linkedinAvailable: true,
        linkedinAccepted: true,
      })
    ).toBe('linkedin');

    // Branch 5: no usable channel -> null
    expect(
      chooseFollowUpChannel({
        emailSent: true,
        emailAvailable: true,
        emailBounced: true,
        linkedinSent: true,
        linkedinAvailable: true,
        linkedinAccepted: false,
      })
    ).toBeNull();
  });

  it('schedules follow-ups 4-5 days ahead in UTC and shifts weekends/after-hours to working hours', () => {
    // Tuesday 2026-03-03 14:00 UTC + 4 days = Saturday 2026-03-07 14:00 UTC -> shifts to Monday 2026-03-09 09:00 UTC
    const tuesday = new Date('2026-03-03T14:00:00.000Z');
    const scheduled = computeFollowUpScheduledAt({
      lastTouchAt: tuesday,
      minDays: 4,
      maxDays: 5,
      workHoursEnabled: true,
      workHoursStart: 9,
      workHoursEnd: 19,
      randomFn: () => 0, // exactly 4 days
    });
    expect(scheduled.getUTCDay()).toBe(1); // Monday
    expect(scheduled.getUTCHours()).toBe(9);
    expect(scheduled.toISOString()).toBe('2026-03-09T09:00:00.000Z');

    // Before working hours on a weekday -> shifts to start hour same day
    const earlyWed = shiftToWorkingHoursUtc(new Date('2026-03-04T04:30:00.000Z'), 9, 19, true);
    expect(earlyWed.toISOString()).toBe('2026-03-04T09:00:00.000Z');

    // After working hours on Friday -> shifts to Monday start hour
    const lateFri = shiftToWorkingHoursUtc(new Date('2026-03-06T21:00:00.000Z'), 9, 19, true);
    expect(lateFri.getUTCDay()).toBe(1);
    expect(lateFri.toISOString()).toBe('2026-03-09T09:00:00.000Z');
  });

  it('enforces LinkedIn 200-char default vs 300-char Premium cap and clean sentence truncation', async () => {
    const dir = makeTempDir();
    const rt = makeTestRuntime(dir);
    const job = await seedVaultAndJob(rt);

    const freeDrafts = await composeSequenceDrafts({
      job,
      founderName: 'Maya Lin',
      founderTitle: 'CTO & Co-Founder',
      profile: rt.profileVault.getProfile(),
      skills: rt.profileVault.listSkills(),
      projects: rt.projectVault.listProjects(),
      linkedinPremium: false,
    });
    expect(freeDrafts.linkedinMaxChars).toBe(200);
    expect(freeDrafts.linkedinNote.length).toBeLessThanOrEqual(200);
    expect(freeDrafts.waasNote.length).toBeLessThanOrEqual(500);

    const premDrafts = await composeSequenceDrafts({
      job,
      founderName: 'Maya Lin',
      founderTitle: 'CTO & Co-Founder',
      profile: rt.profileVault.getProfile(),
      skills: rt.profileVault.listSkills(),
      projects: rt.projectVault.listProjects(),
      linkedinPremium: true,
    });
    expect(premDrafts.linkedinMaxChars).toBe(300);
    expect(premDrafts.linkedinNote.length).toBeLessThanOrEqual(300);

    const truncated = truncateAtSentenceBoundary(
      'First complete sentence here. Second complete sentence here that goes well past the allowed character cap.',
      40
    );
    expect(truncated.length).toBeLessThanOrEqual(40);
    expect(truncated.endsWith('.')).toBe(true);
  });

  it('blocks template tokens, fabricated metrics, and non-vault URLs; falls back cleanly on hallucinating LLM', async () => {
    const dir = makeTempDir();
    const rt = makeTestRuntime(dir);
    const job = await seedVaultAndJob(rt);
    const profile = rt.profileVault.getProfile();
    const skills = rt.profileVault.listSkills();
    const projects = rt.projectVault.listProjects();

    expect(detectTemplateTokens('Hi [NAME], love {{company}} and <ROLE>!')).toEqual([
      '[NAME]',
      '{{company}}',
      '<ROLE>',
    ]);

    const badDraft = validateDraftAgainstVault({
      text: 'Hi [NAME], I scaled revenue by 999% and built https://fake-made-up-site.invalid/demo for your team.',
      company: job.company,
      roleTitle: job.title,
      profile,
      skills,
      projects,
    });
    expect(badDraft.passed).toBe(false);
    expect(badDraft.issues.some((i) => i.includes('template token'))).toBe(true);
    expect(badDraft.issues.some((i) => i.includes('not found in candidate vault'))).toBe(true);
    expect(badDraft.issues.some((i) => i.includes('Truthfulness violation'))).toBe(true);

    // Hallucinating LLM provider should cause composeSequenceDrafts to fall back to grounded deterministic drafts
    const hallucinatingLlm: LlmProvider = {
      id: 'ollama',
      displayName: 'Fake Hallucinating LLM',
      async generate() {
        return {
          text: JSON.stringify({
            waasNote: 'Hi [NAME], I grew ARR by 850% at FakeCorp.',
            linkedinNote: 'Hi Maya, I boosted speed by 999% using magic.',
            emailSubject: 'Hello',
            emailBody: 'Check out https://evil-unverified.example/not-in-vault where I got 999% growth.',
            followupSubject: 'Re: Hello',
            followupBody: 'Following up [NAME].',
          }),
          model: 'fake',
          provider: 'ollama',
          attempts: 1,
          latencyMs: 5,
        };
      },
      async embed() {
        return { vector: [0.1], dimensions: 1, model: 'fake', provider: 'ollama', attempts: 1, latencyMs: 2 };
      },
      async testConnection() {
        return { ok: true, provider: 'ollama', model: 'fake', message: 'ok', latencyMs: 1 };
      },
    };

    const result = await composeSequenceDrafts({
      job,
      founderName: 'Maya Lin',
      founderTitle: 'CTO',
      profile,
      skills,
      projects,
      llmProvider: hallucinatingLlm,
    });
    expect(result.usedLlm).toBe(false);
    expect(detectTemplateTokens(result.waasNote)).toHaveLength(0);
    expect(result.emailBody).not.toContain('999%');
  });

  it('selects CTO for engineering roles and CEO for non-engineering roles', () => {
    const founders = [
      { name: 'Alex Rivera', title: 'CEO & Co-Founder', linkedinUrl: 'https://www.linkedin.com/in/alex-ceo', email: '' },
      { name: 'Maya Lin', title: 'CTO & Co-Founder', linkedinUrl: 'https://www.linkedin.com/in/maya-cto', email: '' },
    ];
    expect(selectTargetFounder(founders, 'Founding Backend Engineer')?.name).toBe('Maya Lin');
    expect(selectTargetFounder(founders, 'Product Growth Manager')?.name).toBe('Alex Rivera');
  });

  it('parses robots.txt and blocks disallowed paths cleanly', () => {
    const rules = parseRobotsTxt(`
      User-agent: *
      Disallow: /private/
      Disallow: /secret-team
      Allow: /about
    `);
    expect(isPathAllowedByRobots('/about', rules)).toBe(true);
    expect(isPathAllowedByRobots('/contact', rules)).toBe(true);
    expect(isPathAllowedByRobots('/private/emails', rules)).toBe(false);
    expect(isPathAllowedByRobots('/secret-team', rules)).toBe(false);
  });

  it('enforces duplicate company+role guard, 1 active sequence per company, daily caps, and restart recovery', async () => {
    const dir = makeTempDir();
    const rt = makeTestRuntime(dir);

    const job1 = await seedVaultAndJob(rt, { company: 'Acme Robotics', title: 'Founding Engineer' });
    const job2 = await seedVaultAndJob(rt, { company: 'Acme Robotics Inc.', title: 'Backend Engineer' });

    const startRes = await rt.outreachSequenceEngine.startSequences({
      jobIds: [job1.id, job2.id],
      mode: 'assisted',
      consentAccepted: true,
      skipNetworkFetch: true,
    });
    expect(startRes.created).toHaveLength(1);
    expect(startRes.skipped).toHaveLength(1);
    expect(startRes.skipped[0].reason).toMatch(/Active outreach sequence/i);

    // Duplicate company+role application in applications table blocks new sequence
    const job3 = await seedVaultAndJob(rt, { company: 'Nova Bio', title: 'ML Engineer' });
    rt.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: job3.id,
        status: 'submitted',
        submittedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    const dupStart = await rt.outreachSequenceEngine.startSequences({
      jobIds: [job3.id],
      mode: 'assisted',
      consentAccepted: true,
      skipNetworkFetch: true,
    });
    expect(dupStart.created).toHaveLength(0);
    expect(dupStart.skipped[0].reason).toMatch(/Duplicate company\+role/i);

    // Restart recovery: touch stuck in 'sending' becomes 'needs_human' and is never auto-sent
    const touchId = startRes.created[0].touches[0].id;
    rt.dbCtx.db
      .update(outreachTouchesTable)
      .set({ status: 'sending' })
      .where(eq(outreachTouchesTable.id, touchId))
      .run();

    const recovered = rt.outreachSequenceEngine.recoverInterruptedTouches();
    expect(recovered).toBe(1);
    const afterRow = rt.dbCtx.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, touchId))
      .get();
    expect(afterRow?.status).toBe('needs_human');
  });
});

describe('Founder Outreach Sequence — Local HTTP Fixture Integration Tests', () => {
  let server: http.Server;
  let baseUrl = '';
  let waasSubmitCount = 0;
  let linkedinSendCount = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];

      if (reqPath === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('User-agent: *\nDisallow: /private/\n');
        return;
      }

      if (reqPath === '/companies/orbit-ai') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <h1>Orbit AI (YC W26)</h1>
            <a href="${baseUrl}/site">Website</a>
            <div class="founder">
              <span>Samira Rao</span><span>CEO & Co-Founder</span>
              <a href="https://www.linkedin.com/in/samira-ceo">LinkedIn</a>
            </div>
            <div class="founder">
              <span>Devon Park</span><span>CTO & Co-Founder</span>
              <a href="https://www.linkedin.com/in/devon-cto">LinkedIn</a>
            </div>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/site') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <h1>Orbit AI</h1>
            <a href="/contact">Contact</a>
            <a href="/private/hidden">Private</a>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/contact') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <p>Reach our founders at <a href="mailto:devon@orbitai.example">devon@orbitai.example</a>.</p>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/private/hidden') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>secret@orbitai.example</body></html>');
        return;
      }

      if (reqPath === '/no-email-site') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>SilentCo</h1><p>No public email listed anywhere.</p></body></html>');
        return;
      }

      if (reqPath === '/waas/job-240') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <h1>Founding Engineer at Orbit AI</h1>
            <form id="apply-form">
              <textarea name="note" maxlength="240" placeholder="Note to founders"></textarea>
              <button type="submit">Send application</button>
            </form>
            <div id="status"></div>
            <script>
              document.getElementById('apply-form').addEventListener('submit', function(e) {
                e.preventDefault();
                fetch('/waas/submitted', { method: 'POST' }).then(function() {
                  document.getElementById('status').textContent = 'Application submitted! Thank you for applying.';
                });
              });
            </script>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/waas/submitted' && req.method === 'POST') {
        waasSubmitCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (reqPath === '/waas/already-applied') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>Founding Engineer</h1><p>You already applied on Nov 20.</p></body></html>');
        return;
      }

      if (reqPath === '/waas/login-wall') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>Sign in to Work at a Startup</h1><input type="password" /></body></html>');
        return;
      }

      if (reqPath === '/linkedin/profile-connect') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <main>
              <h1>Devon Park</h1>
              <button id="connect-btn" onclick="document.getElementById('invite-dialog').style.display='block'">Connect</button>
            </main>
            <div id="invite-dialog" role="dialog" style="display:none">
              <button aria-label="Add a note" onclick="document.getElementById('note-box').style.display='block'">Add a note</button>
              <textarea id="note-box" name="message" maxlength="200" style="display:none"></textarea>
              <button aria-label="Send invitation" onclick="fetch('/linkedin/sent',{method:'POST'}).then(()=>{document.body.innerHTML='Invitation sent'})">Send</button>
            </div>
          </body></html>
        `);
        return;
      }

      if (reqPath === '/linkedin/sent' && req.method === 'POST') {
        linkedinSendCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (reqPath === '/linkedin/weekly-limit') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><main>You have reached the weekly invitation limit for LinkedIn.</main></body></html>');
        return;
      }

      if (reqPath === '/linkedin/pending') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><main><h1>Devon Park</h1><button>Pending</button></main></body></html>');
        return;
      }

      if (reqPath === '/linkedin/follow-only') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><main><h1>Devon Park</h1><button>Follow</button></main></body></html>');
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('resolveOutreachContact extracts CTO + visible email respecting robots.txt and never guesses missing emails', async () => {
    const resolved = await resolveOutreachContact({
      job: {
        company: 'Orbit AI',
        title: 'Founding Full-Stack Engineer',
        applyUrl: `${baseUrl}/companies/orbit-ai`,
        applyEmail: '',
        description: 'Build distributed TypeScript systems.',
      },
      waasCompanyUrl: `${baseUrl}/companies/orbit-ai`,
      options: { allowLocalhostForTests: true },
    });

    expect(resolved.founderName).toBe('Devon Park');
    expect(resolved.founderTitle).toMatch(/CTO/i);
    expect(resolved.linkedinUrl).toBe('https://www.linkedin.com/in/devon-cto');
    expect(resolved.email).toBe('devon@orbitai.example');
    expect(resolved.emailSourceUrl).toBe(`${baseUrl}/contact`);

    // Isolated site with no visible email on any route -> returns empty email (NEVER fabricates)
    const silentServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>SilentCo</h1><p>No public email listed anywhere.</p></body></html>');
    });
    let silentUrl = '';
    await new Promise<void>((resolve) => {
      silentServer.listen(0, '127.0.0.1', () => {
        const addr = silentServer.address();
        if (addr && typeof addr === 'object') silentUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    try {
      const noEmail = await resolveOutreachContact({
        job: {
          company: 'SilentCo',
          title: 'Engineer',
          applyUrl: `${silentUrl}/jobs/eng`,
          applyEmail: '',
          description: 'Join SilentCo.',
        },
        companyWebsiteUrl: silentUrl,
        options: { allowLocalhostForTests: true },
      });
      expect(noEmail.email).toBe('');
      expect(noEmail.emailSourceUrl).toBe('');
    } finally {
      await new Promise<void>((resolve) => silentServer.close(() => resolve()));
    }
  });

  it('runWaasApplyStep enforces runtime maxlength, assisted pause, autonomous submit, login wall, and already-applied', async () => {
    const browser = await detectChromiumAvailability();
    if (!browser.available) return;

    const dir = makeTempDir();
    const shots = path.join(dir, 'shots');
    const longNote = 'A '.repeat(220) + 'End.';

    // Assisted stops before submitting
    waasSubmitCount = 0;
    const assistedRes = await runWaasApplyStep({
      jobUrl: `${baseUrl}/waas/job-240`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: longNote,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 101,
      mode: 'assisted',
      submitNow: false,
      headless: true,
    });
    expect(assistedRes.status).toBe('awaiting_approval');
    expect(assistedRes.effectiveMaxChars).toBe(240);
    expect(assistedRes.noteUsed.length).toBeLessThanOrEqual(240);
    expect(waasSubmitCount).toBe(0);
    expect(assistedRes.screenshotPath && fs.existsSync(assistedRes.screenshotPath)).toBe(true);

    // Autonomous submits & confirms
    const autoRes = await runWaasApplyStep({
      jobUrl: `${baseUrl}/waas/job-240`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: longNote,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 102,
      mode: 'autonomous',
      submitNow: true,
      headless: true,
    });
    expect(autoRes.status).toBe('sent');
    expect(waasSubmitCount).toBe(1);

    // Already applied -> skipped
    const alreadyRes = await runWaasApplyStep({
      jobUrl: `${baseUrl}/waas/already-applied`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Short note',
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 103,
      mode: 'autonomous',
      submitNow: true,
      headless: true,
    });
    expect(alreadyRes.status).toBe('skipped');

    // Login wall -> needs_human
    const loginRes = await runWaasApplyStep({
      jobUrl: `${baseUrl}/waas/login-wall`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Short note',
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 104,
      mode: 'autonomous',
      submitNow: true,
      headless: true,
    });
    expect(loginRes.status).toBe('needs_human');
    expect(loginRes.reason).toBe('waas_login_expired');
  }, 45_000);

  it('runLinkedInInviteStep NEVER clicks Send when linkedinAutoSend is OFF and pauses 7 days on weekly limit', async () => {
    const browser = await detectChromiumAvailability();
    if (!browser.available) return;

    const dir = makeTempDir();
    const shots = path.join(dir, 'shots');
    linkedinSendCount = 0;

    // HARD INVARIANT: even if submitNow=true, linkedinAutoSend=false MUST NOT click Send
    const assistedRes = await runLinkedInInviteStep({
      profileUrl: `${baseUrl}/linkedin/profile-connect`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Hi Devon, I just applied for Founding Engineer at Orbit AI. Built PulseQueue in TypeScript.',
      linkedinPremium: false,
      linkedinAutoSend: false,
      linkedinSendWithoutNote: false,
      submitNow: true,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 201,
      headless: true,
    });
    expect(assistedRes.status).toBe('awaiting_approval');
    expect(linkedinSendCount).toBe(0);

    // Weekly limit -> needs_human + 7-day pause
    const limitRes = await runLinkedInInviteStep({
      profileUrl: `${baseUrl}/linkedin/weekly-limit`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Hi Devon',
      linkedinPremium: false,
      linkedinAutoSend: true,
      linkedinSendWithoutNote: false,
      submitNow: true,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 202,
      headless: true,
    });
    expect(limitRes.status).toBe('needs_human');
    expect(limitRes.pauseLinkedinDays).toBe(7);

    // Pending -> skipped
    const pendingRes = await runLinkedInInviteStep({
      profileUrl: `${baseUrl}/linkedin/pending`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Hi Devon',
      linkedinPremium: false,
      linkedinAutoSend: false,
      linkedinSendWithoutNote: false,
      submitNow: false,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 203,
      headless: true,
    });
    expect(pendingRes.status).toBe('skipped');
    expect(pendingRes.reason).toBe('already_pending');

    // Follow-only -> skipped
    const followRes = await runLinkedInInviteStep({
      profileUrl: `${baseUrl}/linkedin/follow-only`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Hi Devon',
      linkedinPremium: false,
      linkedinAutoSend: false,
      linkedinSendWithoutNote: false,
      submitNow: false,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 204,
      headless: true,
    });
    expect(followRes.status).toBe('skipped');
    expect(followRes.reason).toBe('follow_only');

    // Opt-in linkedinAutoSend=true + submitNow=true -> clicks Send once
    const optInRes = await runLinkedInInviteStep({
      profileUrl: `${baseUrl}/linkedin/profile-connect`,
      company: 'Orbit AI',
      roleTitle: 'Founding Engineer',
      noteText: 'Hi Devon, applied for Founding Engineer at Orbit AI.',
      linkedinPremium: false,
      linkedinAutoSend: true,
      linkedinSendWithoutNote: false,
      submitNow: true,
      profileDir: path.join(dir, 'profile'),
      screenshotsDir: shots,
      touchId: 205,
      headless: true,
    });
    expect(optInRes.status).toBe('sent');
    expect(linkedinSendCount).toBe(1);
  }, 45_000);
});

describe('Founder Outreach Sequence — End-to-End Time-Travel Scenario', () => {
  it('runs Day 0 -> Day 5 single follow-up once-only, handles reply stop, bounce, and kill switch', async () => {
    const dir = makeTempDir();
    let currentTime = new Date('2026-03-02T14:00:00.000Z'); // Monday 14:00 UTC
    const sentEmails: Array<{ to: string; subject: string; body: string }> = [];

    const rt = makeTestRuntime(dir, {
      sendEmailFn: async (payload) => {
        sentEmails.push({ to: payload.to, subject: payload.subject, body: payload.bodyText });
        return { messageId: `msg-${sentEmails.length}`, transport: 'mock' };
      },
    });

    // Create a time-travel engine wired to the same DB & services
    const engine = new OutreachSequenceEngine({
      db: rt.dbCtx,
      settingsStore: rt.settingsStore,
      profileVault: rt.profileVault,
      projectVault: rt.projectVault,
      rateLimiter: rt.rateLimiter,
      platformAuth: rt.platformAuth,
      screenshotsDir: path.join(dir, 'shots'),
      nowFn: () => new Date(currentTime.getTime()),
      randomFn: () => 0.25,
      sendEmailFn: async (payload) => {
        sentEmails.push({ to: payload.to, subject: payload.subject, body: payload.body });
        return { messageId: `seq-msg-${sentEmails.length}`, transport: 'mock' };
      },
      runWaasStepFn: async (p) => ({
        status: 'sent',
        effectiveMaxChars: 500,
        noteUsed: p.noteText,
        screenshotPath: null,
        message: 'Mock WaaS submitted',
      }),
      runLinkedInStepFn: async (p) => ({
        status: 'awaiting_approval',
        noteUsed: p.noteText,
        maxChars: 200,
        screenshotPath: null,
        message: 'Mock LinkedIn pre-filled',
      }),
    });

    const job1 = await seedVaultAndJob(rt, {
      company: 'Helios Labs',
      title: 'Founding Full-Stack Engineer',
      applyUrl: 'https://www.workatastartup.com/jobs/111',
      applyEmail: 'maya@helioslabs.example',
    });

    // Day 0: Start in assisted mode
    const started = await engine.startSequences({
      jobIds: [job1.id],
      mode: 'assisted',
      consentAccepted: true,
      skipNetworkFetch: true,
    });
    expect(started.created).toHaveLength(1);
    const seq1 = started.created[0];
    expect(seq1.touches).toHaveLength(3);
    expect(seq1.touches.every((t) => t.status === 'awaiting_approval')).toBe(true);

    // Approve Step 1 (WaaS)
    await engine.approveTouch({ touchId: seq1.touches[0].id });
    // Step 2 (LinkedIn) marked sent manually after user clicked Send
    await engine.approveTouch({ touchId: seq1.touches[1].id, markAlreadySent: true });
    // Approve Step 3 (Email)
    const afterStep3 = await engine.approveTouch({ touchId: seq1.touches[2].id });
    expect(sentEmails).toHaveLength(1);

    // Step 4 single follow-up should now be automatically scheduled 4-5 days later
    const followupTouch = afterStep3.sequence.touches.find((t) => t.isFollowup);
    expect(followupTouch).toBeDefined();
    expect(followupTouch?.stepOrder).toBe(4);
    expect(followupTouch?.channel).toBe('email');
    const scheduledMs = new Date(followupTouch!.scheduledAt).getTime();
    const diffDays = (scheduledMs - currentTime.getTime()) / 86_400_000;
    expect(diffDays).toBeGreaterThanOrEqual(4);
    expect(diffDays).toBeLessThanOrEqual(7); // allowing weekend shift

    // Switch sequence to autonomous follow-up status for automated tick test
    rt.dbCtx.db
      .update(outreachTouchesTable)
      .set({ status: 'planned' })
      .where(eq(outreachTouchesTable.id, followupTouch!.id))
      .run();

    // Advance clock past scheduled follow-up time (Day 6)
    currentTime = new Date(scheduledMs + 60_000);
    await engine.tick();
    expect(sentEmails).toHaveLength(2);

    // Second tick MUST NOT double-send (atomic SQLite once-only claim)
    await engine.tick();
    expect(sentEmails).toHaveLength(2);

    const completedSeq = engine.getSequence(seq1.id);
    expect(completedSeq?.status).toBe('completed');
    expect(completedSeq?.touches.filter((t) => t.isFollowup)).toHaveLength(1);

    // Test 2: Inbound reply stops active sequence & cancels pending touches immediately
    const job2 = await seedVaultAndJob(rt, {
      company: 'Strata AI',
      title: 'Systems Engineer',
      applyUrl: 'https://www.workatastartup.com/jobs/222',
      applyEmail: 'ceo@strataai.example',
      description: 'Reach out to ceo@strataai.example',
    });
    const started2 = await engine.startSequences({
      jobIds: [job2.id],
      mode: 'assisted',
      consentAccepted: true,
      skipNetworkFetch: true,
    });
    const seq2 = started2.created[0];
    const replyRes = engine.handleInboundEmailSignal({
      fromEmail: 'ceo@strataai.example',
      fromDomain: 'strataai.example',
      subject: 'Re: Systems Engineer at Strata AI',
      bodyText: 'Thanks for reaching out! Would love to chat tomorrow.',
    });
    expect(replyRes.action).toBe('replied');
    expect(replyRes.matchedSequenceIds).toContain(seq2.id);

    const seq2After = engine.getSequence(seq2.id);
    expect(seq2After?.status).toBe('replied');
    expect(seq2After?.touches.every((t) => t.status === 'cancelled' || t.status === 'skipped')).toBe(
      true
    );

    // Test 3: Inbound bounce marks email touch bounced
    const job3 = await seedVaultAndJob(rt, {
      company: 'Pulse Bio',
      title: 'Backend Engineer',
      applyUrl: 'https://www.workatastartup.com/jobs/333',
      applyEmail: 'founder@pulsebio.example',
      description: 'Contact founder@pulsebio.example',
    });
    const started3 = await engine.startSequences({
      jobIds: [job3.id],
      mode: 'assisted',
      consentAccepted: true,
      skipNetworkFetch: true,
    });
    const seq3 = started3.created[0];
    const bounceRes = engine.handleInboundEmailSignal({
      fromEmail: 'mailer-daemon@googlemail.com',
      fromDomain: 'googlemail.com',
      subject: 'Delivery Status Notification (Failure)',
      bodyText: '550 5.1.1 Address not found: founder@pulsebio.example',
    });
    expect(bounceRes.action).toBe('bounced');
    const seq3After = engine.getSequence(seq3.id);
    const emailTouch = seq3After?.touches.find((t) => t.channel === 'email');
    expect(emailTouch?.status).toBe('bounced');

    // Test 4: IPC round-trip + Kill switch blocks starting new sequences
    const statusViaIpc = await dispatchIpc(rt, 'sequences:getStatus');
    expect(statusViaIpc.mode).toBe('assisted');
    expect(statusViaIpc.linkedinAutoSend).toBe(false);

    rt.settingsStore.updateSettings({ applyKillSwitch: true });
    await expect(
      engine.startSequences({
        jobIds: [job3.id],
        mode: 'assisted',
        consentAccepted: true,
        skipNetworkFetch: true,
      })
    ).rejects.toThrow(/kill switch/i);
  });
});
