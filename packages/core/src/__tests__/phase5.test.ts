import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@autoapply/shared';
import {
  classifyJobSourceKey,
  computeRandomDelayMs,
  createCoreRuntime,
  detectChallengeOrCaptcha,
  dispatchIpc,
  extractEmailInstructions,
  isWithinWorkingHours,
  normalizeCompanyRoleKey,
  type EmailSendPayload,
} from '@autoapply/core';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p5-'));
}

async function startLocalMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind local server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function seedCandidateAndDocs(runtime: ReturnType<typeof createCoreRuntime>) {
  runtime.profileVault.saveProfile({
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+1-555-0199',
    location: 'San Francisco, CA',
    headline: 'Senior Full-Stack & AI Engineer',
    summary: 'Senior engineer with TypeScript, React, SQLite, PostgreSQL, and Playwright expertise.',
    linkedinUrl: 'https://linkedin.com/in/ada',
    githubUrl: 'https://github.com/ada',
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
        bullets: ['Built TypeScript job automation cutting p95 latency by 42%.'],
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
      expectedCtc: '165000 USD',
      relocation: false,
      remotePreference: 'remote',
      targetRoles: ['Senior TypeScript Engineer'],
    },
  });
}

describe('Phase 5 Apply Engine & Safety Rails', () => {
  const dirsToClean: string[] = [];
  const serversToClose: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of serversToClose.splice(0)) {
      await close();
    }
    for (const dir of dirsToClean.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates pure safety rail helpers (classification, working hours, random delay, CAPTCHA/OTP, email parsing)', () => {
    expect(
      classifyJobSourceKey({
        source: 'linkedin_jobs',
        applyUrl: 'https://www.linkedin.com/jobs/view/12345',
        applyMethod: 'easy_apply',
        applyEmail: '',
      })
    ).toBe('linkedin');

    expect(
      classifyJobSourceKey({
        source: 'ats_greenhouse',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/123',
        applyMethod: 'external_form',
        applyEmail: '',
      })
    ).toBe('greenhouse');

    expect(
      classifyJobSourceKey({
        source: 'manual',
        applyUrl: 'mailto:jobs@acme.io',
        applyMethod: 'email',
        applyEmail: 'jobs@acme.io',
      })
    ).toBe('email');

    expect(normalizeCompanyRoleKey('Acme, Inc.', 'Senior Engineer (Remote)')).toBe(
      normalizeCompanyRoleKey('Acme Inc', 'Senior Engineer Remote')
    );

    const morning = new Date(2026, 10, 16, 11, 30, 0);
    const lateNight = new Date(2026, 10, 16, 22, 30, 0);
    expect(isWithinWorkingHours(morning, DEFAULT_APP_SETTINGS)).toBe(true);
    expect(isWithinWorkingHours(lateNight, DEFAULT_APP_SETTINGS)).toBe(false);

    expect(computeRandomDelayMs(20, 90, () => 0)).toBe(20000);
    expect(computeRandomDelayMs(20, 90, () => 1)).toBe(90000);

    expect(detectChallengeOrCaptcha('Please solve the reCAPTCHA before continuing')).toMatch(
      /CAPTCHA/i
    );
    expect(detectChallengeOrCaptcha('Enter the 6-digit OTP verification code sent to your phone')).toMatch(
      /OTP/i
    );
    expect(detectChallengeOrCaptcha('Submit your engineering application')).toBeNull();

    const parsedEmail = extractEmailInstructions(
      {
        title: 'Senior Full-Stack Engineer',
        company: 'NovaLabs',
        applyEmail: '',
        applyUrl: 'https://novalabs.example/careers',
        description:
          'To apply, send your resume to hiring@novalabs.io with the subject: "Application - <Role> - <Name>" before Friday.',
      },
      { fullName: 'Ada Lovelace' }
    );
    expect(parsedEmail.recipientEmail).toBe('hiring@novalabs.io');
    expect(parsedEmail.matchedSubjectInstruction).toBe(true);
    expect(parsedEmail.subject).toBe('Application - Senior Full-Stack Engineer - Ada Lovelace');
  });

  it('executes Board Easy Apply via real Playwright, stops on legal work-auth question (never guesses), saves Q&A to Answer Bank, captures screenshots, and completes on resume', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    let submittedPayload: Record<string, unknown> | null = null;

    const server = await startLocalMockServer((req, res) => {
      if (req.url === '/linkedin-easy' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <h1>Senior TypeScript Engineer — LinkedIn</h1>
            <button id="open-btn" onclick="document.getElementById('modal').style.display='block'; this.style.display='none'">Easy Apply</button>
            <div id="modal" style="display:none">
              <div id="step1">
                <label for="email">Email Address</label>
                <input id="email" name="email" type="email" required />
                <label for="phone">Phone Number</label>
                <input id="phone" name="phone" type="tel" required />
                <label for="resume">Upload Resume</label>
                <input id="resume" name="resume" type="file" />
                <button type="button" onclick="document.getElementById('step1').style.display='none'; document.getElementById('step2').style.display='block'">Next</button>
              </div>
              <div id="step2" style="display:none">
                <label for="workauth">Are you legally authorized to work in the United States?</label>
                <input id="workauth" name="workauth" type="text" required />
                <button type="button" onclick="window.__done = { email: document.getElementById('email').value, workauth: document.getElementById('workauth').value }; document.body.innerHTML='<h2>Submitted!</h2>'; fetch('/submit', { method: 'POST', body: JSON.stringify(window.__done) })">Submit application</button>
              </div>
            </div>
          </body></html>
        `);
        return;
      }
      if (req.url === '/submit' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          submittedPayload = JSON.parse(raw || '{}') as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        });
        return;
      }
      res.writeHead(200);
      res.end('OK');
    });
    serversToClose.push(server.close);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'p5-board.db'),
      logPath: path.join(dir, 'p5-board.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      screenshotsRootDir: path.join(dir, 'shots'),
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%MockPDF\n', 'utf8');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      fetchFn: (async () => new Response('<html>Open</html>', { status: 200 })) as unknown as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      playwrightProfileDir: path.join(dir, 'pw-profile'),
      applyWorkHoursEnabled: false,
      applyMinDelaySec: 0,
      applyMaxDelaySec: 0,
    });
    seedCandidateAndDocs(runtime);
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 6 });

    const job = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Senior TypeScript Engineer',
      company: 'LinkedInCo',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: `${server.baseUrl}/linkedin-easy`,
      applyMethod: 'easy_apply',
      source: 'linkedin',
      description: 'Senior TypeScript Engineer role working on distributed automation.',
    });

    await dispatchIpc(runtime, 'documents:generate', {
      jobId: job.id,
      templateId: 'classic-ats',
      maxIterations: 1,
    });

    // Enqueue in AUTO mode to verify legal work-auth NEVER guesses and still stops for human
    const queued = await dispatchIpc(runtime, 'apply:enqueue', {
      jobId: job.id,
      mode: 'auto',
      dryRun: false,
    });
    expect(queued.sourceKey).toBe('linkedin');

    const step1 = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: queued.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });

    expect(step1.processed).toBe(true);
    expect(step1.item?.status).toBe('needs_human');
    expect(step1.item?.pendingQuestion?.fieldType).toBe('legal');
    expect(step1.item?.pendingQuestion?.question).toContain('legally authorized to work');
    expect(step1.item?.screenshots.length).toBeGreaterThanOrEqual(2);
    expect(submittedPayload).toBeNull();

    // Verify screenshot base64 endpoint works
    const shotData = await dispatchIpc(runtime, 'apply:getScreenshotBase64', {
      imagePath: step1.item!.screenshots[0].imagePath,
    });
    expect(shotData.mimeType).toBe('image/png');
    expect(shotData.base64.length).toBeGreaterThan(100);

    // User answers legal question -> saved to Answer Bank -> strategy resumes and submits!
    const resumed = await dispatchIpc(runtime, 'apply:submitHumanResponse', {
      queueItemId: queued.id,
      answer: 'Yes',
      saveToAnswerBank: true,
    });

    expect(resumed.status).toBe('succeeded');
    expect(submittedPayload).toEqual({
      email: 'ada@example.com',
      workauth: 'Yes',
    });

    const bank = await dispatchIpc(runtime, 'answerBank:list', {});
    expect(
      bank.entries.some(
        (e) =>
          e.question.includes('legally authorized to work') && e.answer === 'Yes'
      )
    ).toBe(true);

    const tracking = await dispatchIpc(runtime, 'apply:listApplications', {});
    expect(tracking.applications[0]?.status).toBe('submitted');

    runtime.dbCtx.close();
  }, 45000);

  it('executes ATS Hosted Form strategy via Playwright with EEO Decline default, review-first gate, and final approval', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    let atsSubmitted: Record<string, string> | null = null;

    const server = await startLocalMockServer((req, res) => {
      if (req.url?.startsWith('/greenhouse') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <html><body>
            <h1>Greenhouse Application</h1>
            <form>
              <label for="first_name">First Name</label>
              <input id="first_name" name="first_name" type="text" required />
              <label for="last_name">Last Name</label>
              <input id="last_name" name="last_name" type="text" required />
              <label for="email">Email</label>
              <input id="email" name="email" type="email" required />
              <label for="resume_file">Resume</label>
              <input id="resume_file" name="resume" type="file" />
              <label for="cover_letter_text">Cover Letter</label>
              <textarea id="cover_letter_text" name="cover_letter"></textarea>
              <label for="gender">Gender</label>
              <select id="gender" name="gender">
                <option value="">Select</option>
                <option value="female">Female</option>
                <option value="decline">Decline to self-identify</option>
              </select>
              <button type="button" onclick="fetch('/greenhouse-submit', { method: 'POST', body: JSON.stringify({ first: document.getElementById('first_name').value, gender: document.getElementById('gender').value }) })">Submit Application</button>
            </form>
          </body></html>
        `);
        return;
      }
      if (req.url === '/greenhouse-submit' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          atsSubmitted = JSON.parse(raw || '{}') as Record<string, string>;
          res.writeHead(200);
          res.end('{"ok":true}');
        });
        return;
      }
      res.writeHead(200);
      res.end('OK');
    });
    serversToClose.push(server.close);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'p5-ats.db'),
      logPath: path.join(dir, 'p5-ats.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      screenshotsRootDir: path.join(dir, 'shots'),
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%MockPDF\n', 'utf8');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      fetchFn: (async () => new Response('<html>Open</html>', { status: 200 })) as unknown as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      playwrightProfileDir: path.join(dir, 'pw-profile'),
      applyWorkHoursEnabled: false,
      applyMinDelaySec: 0,
      applyMaxDelaySec: 0,
    });
    seedCandidateAndDocs(runtime);

    const job = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Platform Engineer',
      company: 'AcmeCorp',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: `${server.baseUrl}/greenhouse?source=greenhouse.io`,
      applyMethod: 'external_form',
      source: 'greenhouse',
      description: 'Platform engineering on Greenhouse ATS.',
    });

    await dispatchIpc(runtime, 'documents:generate', {
      jobId: job.id,
      templateId: 'modern-ats',
      maxIterations: 1,
    });

    // Default mode is review_first -> pauses prior to clicking Submit
    const q = await dispatchIpc(runtime, 'apply:enqueue', { jobId: job.id });
    expect(q.mode).toBe('review_first');
    expect(q.sourceKey).toBe('greenhouse');

    const paused = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: q.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(paused.item?.status).toBe('review_pending');
    expect(paused.item?.filledFields.Gender).toBe('Decline to self-identify');
    expect(atsSubmitted).toBeNull();

    // Approve & submit
    const completed = await dispatchIpc(runtime, 'apply:submitHumanResponse', {
      queueItemId: q.id,
      approveAutoSubmit: true,
    });
    expect(completed.status).toBe('succeeded');
    expect(atsSubmitted).toEqual({
      first: 'Ada',
      gender: 'decline',
    });

    runtime.dbCtx.close();
  }, 45000);

  it('executes Email Apply strategy honoring JD subject instructions, Dry-Run, and Fallback browser strategy', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    const sentEmails: EmailSendPayload[] = [];

    const server = await startLocalMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><form><label for="name">Full Name</label><input id="name" /></form></body></html>');
    });
    serversToClose.push(server.close);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'p5-email.db'),
      logPath: path.join(dir, 'p5-email.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      screenshotsRootDir: path.join(dir, 'shots'),
      sendEmailFn: async (payload) => {
        sentEmails.push(payload);
        return { messageId: 'msg-123', transport: 'smtp' };
      },
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%MockPDF\n', 'utf8');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      fetchFn: (async () => new Response('<html>Open</html>', { status: 200 })) as unknown as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      playwrightProfileDir: path.join(dir, 'pw-profile'),
      applyWorkHoursEnabled: false,
      applyMinDelaySec: 0,
      applyMaxDelaySec: 0,
    });
    seedCandidateAndDocs(runtime);

    const emailJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Staff TypeScript Architect',
      company: 'BeaconLabs',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'mailto:talent@beaconlabs.io',
      applyMethod: 'email',
      applyEmail: 'talent@beaconlabs.io',
      source: 'direct',
      description:
        'Send your resume to talent@beaconlabs.io with the subject: "Application: [Role] - [Name]".',
    });

    await dispatchIpc(runtime, 'documents:generate', {
      jobId: emailJob.id,
      templateId: 'classic-ats',
      maxIterations: 1,
    });

    // Dry-Run does NOT send email
    const dryItem = await dispatchIpc(runtime, 'apply:enqueue', {
      jobId: emailJob.id,
      mode: 'auto',
      dryRun: true,
    });
    const dryRes = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: dryItem.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(dryRes.item?.status).toBe('dry_run');
    expect(dryRes.item?.emailPreview?.to).toBe('talent@beaconlabs.io');
    expect(dryRes.item?.emailPreview?.subject).toBe(
      'Application: Staff TypeScript Architect - Ada Lovelace'
    );
    expect(sentEmails).toHaveLength(0);

    // Real Auto send
    const liveItem = await dispatchIpc(runtime, 'apply:enqueue', {
      jobId: emailJob.id,
      mode: 'auto',
      dryRun: false,
    });
    const liveRes = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: liveItem.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(liveRes.item?.status).toBe('succeeded');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].attachments).toHaveLength(2);

    // Audit log recorded send_email
    const audits = await dispatchIpc(runtime, 'audit:list', { limit: 20 });
    expect(audits.entries.some((a) => a.actionType === 'send_email' && a.status === 'succeeded')).toBe(
      true
    );

    // Fallback strategy pre-fills and returns review_pending/needs_human
    const fallbackJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Backend Engineer',
      company: 'CustomPortal',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: `${server.baseUrl}/custom-portal`,
      applyMethod: 'external_form',
      source: 'custom',
      description: 'Custom careers portal job.',
    });
    await dispatchIpc(runtime, 'documents:generate', {
      jobId: fallbackJob.id,
      templateId: 'classic-ats',
      maxIterations: 1,
    });
    const fbQ = await dispatchIpc(runtime, 'apply:enqueue', { jobId: fallbackJob.id });
    const fbRes = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: fbQ.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(fbRes.item?.strategyUsed).toBe('fallback_assisted');
    expect(fbRes.item?.filledFields['Full Name']).toBe('Ada Lovelace');

    runtime.dbCtx.close();
  }, 45000);

  it('enforces Safety Rails: CAPTCHA immediate stop, Kill Switch, Duplicate Company+Role guard, Freshness closed skip, Daily Cap, and startup recovery', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    let closedRouteIsClosed = false;

    const server = await startLocalMockServer((req, res) => {
      if (req.url === '/captcha') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h2>Security Verification</h2><p>Please complete reCAPTCHA to continue.</p></body></html>');
        return;
      }
      if (req.url === '/closed-check') {
        if (closedRouteIsClosed) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Job not found');
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body>Open role</body></html>');
        }
        return;
      }
      res.writeHead(200);
      res.end('OK');
    });
    serversToClose.push(server.close);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'p5-safety.db'),
      logPath: path.join(dir, 'p5-safety.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      screenshotsRootDir: path.join(dir, 'shots'),
      sendEmailFn: async () => ({ messageId: 'ok', transport: 'smtp' }),
      renderPdfFn: async ({ outputPath }) => {
        const buf = Buffer.from('%PDF-1.4\n%MockPDF\n', 'utf8');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      fetchFn: ((input: RequestInfo | URL, init?: RequestInit) =>
        globalThis.fetch(input, init)) as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      playwrightProfileDir: path.join(dir, 'pw-profile'),
      applyWorkHoursEnabled: false,
      applyMinDelaySec: 0,
      applyMaxDelaySec: 0,
      applyDailyCaps: {
        ...DEFAULT_APP_SETTINGS.applyDailyCaps,
        email: 1, // Tight cap of 1/day for test
      },
    });
    seedCandidateAndDocs(runtime);

    // 1. CAPTCHA stop
    const captchaJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Frontend Engineer',
      company: 'ShieldCo',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: `${server.baseUrl}/captcha`,
      applyMethod: 'easy_apply',
      source: 'linkedin',
      description: 'Frontend Engineer on LinkedIn.',
    });
    await dispatchIpc(runtime, 'documents:generate', { jobId: captchaJob.id, maxIterations: 1 });
    const cQ = await dispatchIpc(runtime, 'apply:enqueue', { jobId: captchaJob.id, mode: 'auto' });
    const cRes = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: cQ.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(cRes.item?.status).toBe('needs_human');
    expect(cRes.item?.lastError).toMatch(/CAPTCHA/i);
    expect(cRes.item?.screenshots.length).toBeGreaterThanOrEqual(1);

    // 2. Freshness check marks closed job and cancels apply
    const freshJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'QA Engineer',
      company: 'CloseSoon',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: `${server.baseUrl}/closed-check`,
      applyMethod: 'external_form',
      source: 'custom',
      description: 'QA automation role.',
    });
    await dispatchIpc(runtime, 'documents:generate', { jobId: freshJob.id, maxIterations: 1 });
    const fQ = await dispatchIpc(runtime, 'apply:enqueue', { jobId: freshJob.id, mode: 'auto' });
    closedRouteIsClosed = true;
    const fRes = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: fQ.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(fRes.item?.status).toBe('cancelled');
    expect(fRes.item?.lastError).toMatch(/closed posting/i);

    // 3. Daily cap & Duplicate company+role guard
    const mail1 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Backend Architect',
      company: 'MailCapOne',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'mailto:hr1@mailcapone.io',
      applyMethod: 'email',
      applyEmail: 'hr1@mailcapone.io',
      source: 'direct',
      description: 'Email hr1@mailcapone.io to apply.',
    });
    await dispatchIpc(runtime, 'documents:generate', { jobId: mail1.id, maxIterations: 1 });
    const m1Q = await dispatchIpc(runtime, 'apply:enqueue', { jobId: mail1.id, mode: 'auto' });
    const m1Res = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: m1Q.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(m1Res.item?.status).toBe('succeeded');

    // Duplicate company+role (re-posted with punctuation variation at same location/URL) blocked by ApplyEngine!
    const dupSame = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Backend Architect!',
      company: 'MailCapOne',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'mailto:hr1@mailcapone.io',
      applyMethod: 'email',
      applyEmail: 'hr1@mailcapone.io',
      source: 'direct',
      description: 'Duplicate check on same posting with punctuation difference.',
    });
    await dispatchIpc(runtime, 'documents:generate', { jobId: dupSame.id, maxIterations: 1 });
    await expect(
      dispatchIpc(runtime, 'apply:enqueue', { jobId: dupSame.id, mode: 'auto', dryRun: false })
    ).rejects.toThrow(/Duplicate company\+role/i);

    // Different company via email hits daily cap of 1
    const mail2 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Backend Architect',
      company: 'MailCapTwo',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'mailto:hr@mailcaptwo.io',
      applyMethod: 'email',
      applyEmail: 'hr@mailcaptwo.io',
      source: 'direct',
      description: 'Second email apply.',
    });
    await dispatchIpc(runtime, 'documents:generate', { jobId: mail2.id, maxIterations: 1 });
    const m2Q = await dispatchIpc(runtime, 'apply:enqueue', { jobId: mail2.id, mode: 'auto' });
    const m2Res = await dispatchIpc(runtime, 'apply:processNext', {
      queueItemId: m2Q.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    expect(m2Res.processed).toBe(false);
    expect(m2Res.blockedReason).toMatch(/Daily cap \(1\/1\) reached for email/i);

    // 4. Global Kill Switch blocks enqueueing and dequeuing
    const ks = await dispatchIpc(runtime, 'apply:setKillSwitch', { active: true });
    expect(ks.killSwitch).toBe(true);
    const ksNext = await dispatchIpc(runtime, 'apply:processNext', { bypassWorkingHours: true });
    expect(ksNext.blockedReason).toMatch(/Kill Switch/i);

    // 5. Simulate interrupted 'running' item recovered on restart
    runtime.dbCtx.sqlite
      .prepare("UPDATE apply_queue SET status = 'running' WHERE id = ?")
      .run(m2Q.id);
    runtime.dbCtx.close();

    const reopened = createCoreRuntime({
      dbPath: path.join(dir, 'p5-safety.db'),
      logPath: path.join(dir, 'p5-safety.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      screenshotsRootDir: path.join(dir, 'shots'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });
    const listAfterRestart = await dispatchIpc(reopened, 'apply:listQueue', {});
    const recovered = listAfterRestart.items.find((i) => i.id === m2Q.id);
    expect(recovered?.status).toBe('queued');
    reopened.dbCtx.close();
  }, 45000);
});
