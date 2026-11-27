import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CANDIDATE_PROFILE, type CandidateProfile } from '@autoapply/shared';
import { createCoreRuntime } from '../runtime';
import { jobsTable } from '../db/schema';
import { detectChallengeOrCaptcha } from '../apply/safetyRails';
import { resolveScreeningQuestion } from '../apply/screeningQa';
import { renderResumeHtml } from '../documents/templates';

function makeCandidateProfile(): CandidateProfile {
  return {
    ...DEFAULT_CANDIDATE_PROFILE,
    fullName: 'PRIYA PATEL',
    email: 'priya.patel@example.com',
    phone: '+1 415-555-0192',
    location: 'San Francisco, CA',
    headline: 'Full-Stack & AI Software Engineer',
    summary:
      'Computer Science engineer specializing in TypeScript, React, Node.js, and Python LLM workflows.',
    linkedinUrl: 'https://linkedin.com/in/priya-patel-dev',
    githubUrl: 'https://github.com/priyapatel-dev',
    portfolioUrl: 'https://priyapatel.dev',
    education: [
      {
        id: 'edu-1',
        school: 'University of California, Berkeley',
        degree: 'B.S.',
        field: 'Computer Science',
        startDate: '2021',
        endDate: '2025',
        gpa: '3.88',
        coursework: 'Algorithms, Distributed Systems, Databases, Machine Learning',
      },
    ],
    experience: [
      {
        id: 'exp-1',
        company: 'CloudPulse Labs',
        title: 'Software Engineering Intern',
        location: 'San Francisco, CA',
        startDate: 'May 2024',
        endDate: 'Aug 2024',
        current: false,
        bullets: [
          'Worked on a TypeScript and React telemetry dashboard used by 1,200 engineers, cutting p95 render time by 38%.',
          'Responsible for building Python FastAPI microservices and PostgreSQL indexing pipelines handling 45K events/min.',
          'Helped with automated Playwright E2E regression tests that reduced release defects by 42%.',
        ],
      },
    ],
    preferences: {
      ...DEFAULT_CANDIDATE_PROFILE.preferences,
      targetRoles: ['Software Engineer', 'Full-Stack Engineer', 'AI Engineer'],
      workAuthorization: 'Authorized to work in the US without sponsorship',
      remotePreference: 'any',
      noticePeriod: '2 weeks',
    },
  };
}

test('detectChallengeOrCaptcha ignores passive reCAPTCHA footer disclaimers while catching active CAPTCHAs', () => {
  const greenhouseFooter = `
    Apply for Software Engineer at Acme AI
    First Name * Last Name * Email *
    This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.
  `;
  assert.equal(detectChallengeOrCaptcha(greenhouseFooter), null);

  const ashbyFooter = `
    Submit Application
    Protected by reCAPTCHA — Privacy - Terms
  `;
  assert.equal(detectChallengeOrCaptcha(ashbyFooter), null);

  assert.match(
    detectChallengeOrCaptcha('Please solve the reCAPTCHA before continuing') ?? '',
    /CAPTCHA/i
  );
  assert.match(
    detectChallengeOrCaptcha('Verify you are human to continue') ?? '',
    /CAPTCHA|human/i
  );
});

test('resolveScreeningQuestion auto-resolves work auth, sponsorship, education, and motivation without Needs Review', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-phase12-qa-'));
  const runtime = createCoreRuntime({
    dbPath: path.join(tmpDir, 'test.db'),
    logPath: path.join(tmpDir, 'test.log'),
    vaultKeyPath: path.join(tmpDir, 'vault.key'),
    documentsRootDir: path.join(tmpDir, 'docs'),
    renderPdfFn: async ({ html }) => Buffer.from(html, 'utf8'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  try {
    const profile = makeCandidateProfile();
    runtime.profileVault.saveProfile(profile);
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 3 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 3 });
    await runtime.profileVault.upsertSkill({ name: 'Python', category: 'Language', years: 3 });
    const proj = await runtime.projectVault.createProject({
      title: 'MetricFlow - Distributed Query Analyzer',
      oneLineSummary: 'Built a real-time SQL query analyzer in TypeScript and Python cutting slow queries by 41%.',
      detailedDescription: 'Built a real-time SQL query analyzer in TypeScript and Python cutting slow queries by 41%.',
      techStackTags: ['TypeScript', 'React', 'Python', 'PostgreSQL'],
    });

    const skills = runtime.profileVault.listSkills();
    const job = {
      id: 1,
      jobHash: 'j-1',
      externalId: 'j-1',
      source: 'greenhouse',
      title: 'Full-Stack Software Engineer',
      company: 'Acme AI',
      location: 'Remote',
      remoteFlag: true,
      remoteType: 'remote' as const,
      salaryMin: 125000,
      salaryMax: 155000,
      salaryCurrency: 'USD',
      salary: '$125,000 - $155,000',
      description: 'Build TypeScript, React, and Python developer workflows.',
      requirements: ['TypeScript', 'React', 'Python'],
      url: 'https://boards.greenhouse.io/acme/jobs/1',
      canonicalUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      applyMethod: 'external_form' as const,
      applyEmail: '',
      postedAt: new Date().toISOString(),
      discoveredAt: new Date().toISOString(),
      lastCheckedAt: new Date().toISOString(),
      status: 'eligible' as const,
      isNew: true,
      duplicateOfHash: null,
      hardFilterPassed: true,
      hardFilterReasons: [],
      matchScore: 93,
      matchResult: null,
    };

    const baseArgs = {
      humanAnswers: {},
      profileVault: runtime.profileVault,
      profile,
      skills,
      projects: [proj],
      job,
      autoMode: true,
    };

    const workAuth = await resolveScreeningQuestion({
      ...baseArgs,
      questionId: 'q-auth',
      question: 'Are you legally authorized to work in the United States?',
      fieldType: 'radio',
      options: ['Yes', 'No'],
    });
    assert.equal(workAuth.resolved, true);
    assert.equal(workAuth.answer, 'Yes');

    const sponsor = await resolveScreeningQuestion({
      ...baseArgs,
      questionId: 'q-sponsor',
      question: 'Will you now or in the future require sponsorship for employment visa status?',
      fieldType: 'radio',
      options: ['Yes', 'No'],
    });
    assert.equal(sponsor.resolved, true);
    assert.equal(sponsor.answer, 'No');

    const school = await resolveScreeningQuestion({
      ...baseArgs,
      questionId: 'q-school',
      question: 'School / University',
      fieldType: 'text',
    });
    assert.equal(school.resolved, true);
    assert.match(school.answer ?? '', /Berkeley/i);

    const referral = await resolveScreeningQuestion({
      ...baseArgs,
      questionId: 'q-ref',
      question: 'How did you hear about this role?',
      fieldType: 'text',
    });
    assert.equal(referral.resolved, true);
    assert.ok((referral.answer ?? '').length > 0);

    const motivation = await resolveScreeningQuestion({
      ...baseArgs,
      questionId: 'q-why',
      question: 'Why do you want to work at Acme AI?',
      fieldType: 'text',
    });
    assert.equal(motivation.resolved, true);
    assert.match(motivation.answer ?? '', /Acme AI/i);
    assert.match(motivation.answer ?? '', /TypeScript|React|Python/i);
  } finally {
    runtime.dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DocumentGeneratorService rewrites weak openers, enforces distinct action verbs, and renders upgraded Jake LaTeX + Modern templates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-phase12-doc-'));
  const runtime = createCoreRuntime({
    dbPath: path.join(tmpDir, 'test.db'),
    logPath: path.join(tmpDir, 'test.log'),
    vaultKeyPath: path.join(tmpDir, 'vault.key'),
    documentsRootDir: path.join(tmpDir, 'docs'),
    renderPdfFn: async ({ html }) => Buffer.from(html, 'utf8'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  try {
    runtime.profileVault.saveProfile(makeCandidateProfile());
    for (const sk of ['TypeScript', 'React', 'Python', 'FastAPI', 'PostgreSQL', 'Playwright']) {
      await runtime.profileVault.upsertSkill({ name: sk, category: 'Language', years: 2 });
    }
    const now = new Date().toISOString();
    const job = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        jobHash: 'phase12-doc-job',
        externalId: 'p12-1',
        source: 'greenhouse',
        title: 'Full-Stack Software Engineer',
        company: 'Vertex Cloud',
        location: 'San Francisco, CA',
        remoteFlag: 1,
        remoteType: 'remote',
        description:
          'Seeking a Full-Stack Software Engineer experienced in TypeScript, React, Python, FastAPI, PostgreSQL, and Playwright testing.',
        requirementsJson: '[]',
        url: 'https://boards.greenhouse.io/vertex/jobs/1',
        canonicalUrl: 'https://boards.greenhouse.io/vertex/jobs/1',
        applyUrl: 'https://boards.greenhouse.io/vertex/jobs/1',
        applyMethod: 'external_form',
        applyEmail: '',
        postedAt: now,
        discoveredAt: now,
        lastCheckedAt: now,
        status: 'eligible',
        hardFilterPassed: 1,
        hardFilterReasonsJson: '[]',
        matchScore: 95,
      })
      .returning()
      .get();

    const version = await runtime.documentGenerator.generateForJob({
      jobId: job.id,
      templateId: 'classic-ats',
    });

    assert.equal(version.truthfulness.passed, true);
    const expBullets = version.resumeContent.experience[0]?.bullets ?? [];
    assert.equal(expBullets.length, 3);
    for (const bullet of expBullets) {
      assert.doesNotMatch(bullet, /^(worked on|responsible for|helped with)\b/i);
    }
    // Distinct opening verbs
    const openers = expBullets.map((b) => b.split(/\s+/)[0].toLowerCase());
    assert.equal(new Set(openers).size, openers.length, `Expected distinct verbs, got: ${openers.join(', ')}`);

    // Verify upgraded templates render cleanly with two-row headers & print rules
    const classicHtml = renderResumeHtml(version.resumeContent, 'classic-ats');
    assert.ok(classicHtml.includes('@media print'));
    assert.ok(classicHtml.includes('entry-subhead'));
    assert.ok(classicHtml.includes('CloudPulse Labs'));

    const modernHtml = renderResumeHtml(version.resumeContent, 'modern-ats');
    assert.ok(modernHtml.includes('border-left:'));
  } finally {
    runtime.dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AtsFormStrategy auto-fills and submits an iframe-embedded ATS form with Ashby Yes/No toggles and passive reCAPTCHA footer without Needs Review', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-phase12-ats-'));
  let receivedSubmission = false;

  const server = http.createServer((req, res) => {
    if (req.url === '/embed/job_app') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`
        <!doctype html>
        <html>
          <body>
            <form id="app-form" method="POST" action="/submit">
              <label for="first_name">First Name *</label>
              <input id="first_name" name="first_name" required />
              <label for="last_name">Last Name *</label>
              <input id="last_name" name="last_name" required />
              <label for="email">Email *</label>
              <input id="email" name="email" type="email" required />
              <label for="resume">Resume/CV</label>
              <input id="resume" name="resume" type="file" />

              <div class="ashby-application-form-field-entry">
                <label>Are you legally authorized to work in the United States? *</label>
                <button type="button" onclick="this.setAttribute('aria-pressed','true')">Yes</button>
                <button type="button" onclick="this.setAttribute('aria-pressed','true')">No</button>
              </div>

              <div class="ashby-application-form-field-entry">
                <label>Will you now or in the future require sponsorship? *</label>
                <button type="button" onclick="this.setAttribute('aria-pressed','true')">Yes</button>
                <button type="button" onclick="this.setAttribute('aria-pressed','true')">No</button>
              </div>

              <label>
                <input type="checkbox" name="gdpr_consent" required />
                I acknowledge and agree to the Candidate Privacy Policy
              </label>

              <button type="submit">Submit Application</button>
            </form>
            <footer>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</footer>
          </body>
        </html>
      `);
      return;
    }

    if (req.url === '/submit' && req.method === 'POST') {
      receivedSubmission = true;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>Thank you! Your application has been received.</h1></body></html>');
      return;
    }

    // Host page embedding the ATS form inside an iframe
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <!doctype html>
      <html>
        <head><title>Careers — Vertex Cloud</title></head>
        <body>
          <h1>Full-Stack Software Engineer</h1>
          <iframe src="/embed/job_app" width="900" height="750"></iframe>
          <footer>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</footer>
        </body>
      </html>
    `);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const jobUrl = `http://127.0.0.1:${port}/jobs/123`;

  const runtime = createCoreRuntime({
    dbPath: path.join(tmpDir, 'test.db'),
    logPath: path.join(tmpDir, 'test.log'),
    vaultKeyPath: path.join(tmpDir, 'vault.key'),
    documentsRootDir: path.join(tmpDir, 'docs'),
    renderPdfFn: async ({ html }) => Buffer.from(`%PDF-1.4\n${html}`, 'utf8'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  try {
    runtime.settingsStore.updateSettings({
      applyDryRun: false,
      playwrightProfileDir: path.join(tmpDir, 'pw-profile'),
    });
    runtime.profileVault.saveProfile(makeCandidateProfile());
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 3 });

    const now = new Date().toISOString();
    const job = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        jobHash: 'phase12-iframe-ats',
        externalId: 'p12-ats',
        source: 'greenhouse',
        title: 'Full-Stack Software Engineer',
        company: 'Vertex Cloud',
        location: 'San Francisco, CA',
        remoteFlag: 1,
        remoteType: 'remote',
        description: 'Build TypeScript and React systems.',
        requirementsJson: '[]',
        url: jobUrl,
        canonicalUrl: jobUrl,
        applyUrl: jobUrl,
        applyMethod: 'external_form',
        applyEmail: '',
        postedAt: now,
        discoveredAt: now,
        lastCheckedAt: now,
        status: 'eligible',
        hardFilterPassed: 1,
        hardFilterReasonsJson: '[]',
        matchScore: 95,
      })
      .returning()
      .get();

    const doc = await runtime.documentGenerator.generateForJob({ jobId: job.id, templateId: 'classic-ats' });
    runtime.documentGenerator.approveVersion(doc.id);

    const queued = runtime.applyEngine.enqueue({
      jobId: job.id,
      documentVersionId: doc.id,
      mode: 'auto',
      dryRun: false,
    });

    const processed = await runtime.applyEngine.processNext({
      queueItemId: queued.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });

    assert.equal(processed.processed, true);
    assert.equal(processed.item?.status, 'succeeded', `Expected succeeded, got ${processed.item?.status}: ${processed.item?.humanPrompt ?? processed.item?.lastError}`);
    assert.equal(receivedSubmission, true);
    assert.equal(
      processed.item?.filledFields['Are you legally authorized to work in the United States?'],
      'Yes'
    );
    assert.equal(
      processed.item?.filledFields['Will you now or in the future require sponsorship?'],
      'No'
    );
  } finally {
    server.close();
    runtime.dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}, 30_000);
