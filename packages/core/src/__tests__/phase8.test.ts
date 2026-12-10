import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCoreRuntime,
  detectCandidateLevel,
  dispatchIpc,
  evaluateHardFilters,
  extractStartupSignalAndFounder,
  parseResumeDeterministic,
  parseResumeWithLlm,
  sanitizeOutreachLocation,
  type LlmProvider,
} from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-phase8-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 8: Fresher/2027 Eligibility, Offline Resume Parser, Platform Logins & Founder Outreach', () => {
  it('blocks Senior/Lead/3+ yr roles for a 2027 B.Tech CS fresher and scores entry/intern roles into eligible', async () => {
    const dir = makeTempDir();
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'phase8-matching.db'),
      logPath: path.join(dir, 'phase8-matching.log'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    const profile = runtime.profileVault.saveProfile({
      fullName: 'Govind Tiwari',
      email: 'govindtripathi662@gmail.com',
      location: 'India',
      headline: 'B.Tech Computer Science Student (Class of 2027) · Full-Stack & Software Engineering',
      summary: 'Fresher CS undergraduate graduating in 2027 building TypeScript, React, Node.js, and Python projects.',
      education: [
        {
          id: 'edu-1',
          school: 'Institute of Engineering & Technology',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'Authorized in India & Remote globally',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
        salaryFloor: null,
        currency: 'USD',
        preferredLocations: ['Remote', 'India', 'Bengaluru'],
        relocation: true,
        remotePreference: 'any',
        targetRoles: [
          'Software Engineer Intern',
          'Software Engineer',
          'Junior Full-Stack Developer',
          'New Grad Software Engineer',
        ],
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });

    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 0 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 0 });
    await runtime.profileVault.upsertSkill({ name: 'Node.js', category: 'Framework', years: 0 });
    await runtime.profileVault.upsertSkill({ name: 'Python', category: 'Language', years: 0 });
    const skills = runtime.profileVault.listSkills();

    await runtime.projectVault.createProject({
      title: 'Campus Event & Queue Hub',
      oneLineSummary: 'Built a real-time queue & attendance platform with TypeScript, React, and Node.js.',
      description: 'Handled 500+ concurrent student check-ins with WebSockets and SQLite persistence.',
      techStack: ['TypeScript', 'React', 'Node.js', 'SQL'],
      highlights: ['Sub-50ms check-in latency across 500 student accounts'],
      featured: true,
    });

    const level = detectCandidateLevel(profile, skills);
    expect(level.isFresherOrEntry).toBe(true);
    expect(level.hasFutureGraduation).toBe(true);
    expect(level.graduationYear).toBe(2027);

    // Senior role should be rejected by hard filters
    const seniorFilter = evaluateHardFilters({
      job: {
        title: 'Senior Full-Stack Engineer',
        company: 'Vercel',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: 'Requires 5+ years of production TypeScript and React experience.',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: 'USD',
        applyUrl: 'https://vercel.com/careers/senior',
        postedAt: new Date().toISOString(),
      },
      profile,
      skills,
    });
    expect(seniorFilter.passed).toBe(false);
    expect(seniorFilter.reasons.some((r) => /fresher|senior/i.test(r))).toBe(true);

    // Insert genuine entry-level / intern & senior jobs into DB and run MatchingEngine
    const nowIso = new Date().toISOString();
    await runtime.discoveryService.ingestNormalizedJobs([
      {
        source: 'hn_who_is_hiring',
        externalId: 'yc-intern-1',
        title: 'Software Engineer Intern (Full-Stack)',
        company: 'TraceFlow (YC W25)',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description:
          'Early-stage YC W25 startup hiring CS student / 2027 grad Software Engineer Intern. Stack: TypeScript, React, Node.js, Python. Co-Founder: Aarav Mehta (aarav@traceflow.dev).',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: 'USD',
        applyUrl: 'https://traceflow.dev/apply',
        applyEmail: 'aarav@traceflow.dev',
        url: 'https://traceflow.dev/jobs/intern',
        postedAt: nowIso,
      },
      {
        source: 'remoteok',
        externalId: 'senior-1',
        title: 'Staff Backend Architect',
        company: 'MegaCloud',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: 'Lead distributed infrastructure with 8+ years experience.',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: 'USD',
        applyUrl: 'https://megacloud.example/jobs/staff',
        applyEmail: '',
        url: 'https://megacloud.example/jobs/staff',
        postedAt: nowIso,
      },
    ]);

    const rescore = await runtime.matchingEngine.rescoreAll({
      onlyStaleOrUnscored: false,
      useLlm: false,
    });
    expect(rescore.eligibleCount).toBe(1);

    const eligibleJobs = runtime.discoveryService.listJobs({ status: 'eligible', limit: 20 });
    expect(eligibleJobs).toHaveLength(1);
    expect(eligibleJobs[0].title).toBe('Software Engineer Intern (Full-Stack)');
    expect(eligibleJobs[0].matchScore).toBeGreaterThanOrEqual(70);

    const skippedJobs = runtime.discoveryService.listJobs({ status: 'skipped', limit: 20 });
    expect(skippedJobs.some((j) => j.title === 'Staff Backend Architect' && !j.hardFilterPassed)).toBe(true);

    runtime.dbCtx.close();
  });

  it('parses student/fresher resumes deterministically when LLM is offline without fabrication', async () => {
    const sampleResume = `
Govind Tiwari
govindtripathi662@gmail.com | +91 98765 43210 | Bengaluru, India
https://linkedin.com/in/govind-tiwari | https://github.com/govindtiwari

Summary
B.Tech Computer Science student graduating in 2027 passionate about full-stack engineering and developer tools.

Education
B.Tech in Computer Science and Engineering | Institute of Engineering | 2023 - 2027 | CGPA: 8.6/10

Skills
TypeScript, JavaScript, React, Node.js, Python, SQL, PostgreSQL, Git, Docker

Projects
StudySync AI | https://github.com/govindtiwari/studysync
- Built collaborative note syncing app with React, TypeScript, and Node.js.
Campus Placement Tracker
- Indexed 300+ off-campus tech roles using Python and SQLite.
`.trim();

    const deterministic = parseResumeDeterministic(sampleResume);
    expect(deterministic.fullName).toBe('Govind Tiwari');
    expect(deterministic.email).toBe('govindtripathi662@gmail.com');
    expect(deterministic.linkedinUrl).toContain('linkedin.com/in/govind-tiwari');
    expect(deterministic.education[0]?.endDate).toBe('2027');
    expect(deterministic.skills.some((s) => s.name === 'TypeScript')).toBe(true);
    expect(deterministic.skills.some((s) => s.name === 'React')).toBe(true);
    expect(deterministic.experience).toHaveLength(0);
    expect(deterministic.projects.length).toBeGreaterThanOrEqual(1);

    const offlineProvider: LlmProvider = {
      id: 'ollama',
      displayName: 'Ollama Offline',
      async generate() {
        throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
      },
      async embed() {
        return {
          provider: 'ollama',
          model: 'nomic-embed-text',
          dimensions: 0,
          vector: [],
          latencyMs: 1,
          attempts: 1,
          cached: false,
        };
      },
      async testConnection() {
        return { provider: 'ollama', ok: false, latencyMs: 1, model: 'qwen2.5:7b-instruct', message: 'offline' };
      },
    };

    const parsed = await parseResumeWithLlm({
      fileName: 'govind_resume.txt',
      mimeType: 'text/plain',
      base64Content: Buffer.from(sampleResume, 'utf8').toString('base64'),
      provider: offlineProvider,
    });
    expect(parsed.providerUsed).toBe('local-parser');
    expect(parsed.draft.fullName).toBe('Govind Tiwari');
    expect(parsed.draft.email).toBe('govindtripathi662@gmail.com');
  });

  it('tracks setup readiness, direct platform login states, and genuine startup founder outreach', async () => {
    const dir = makeTempDir();
    const sentEmails: Array<{ to: string; subject: string; bodyText: string }> = [];

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'phase8-outreach.db'),
      logPath: path.join(dir, 'phase8-outreach.log'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
      sendEmailFn: async ({ to, subject, bodyText }) => {
        sentEmails.push({ to, subject, bodyText });
        return { messageId: 'outreach-msg-1', transport: 'smtp' };
      },
    });

    // Initially setup is incomplete
    const initialSetup = await dispatchIpc(runtime, 'setup:getStatus');
    expect(initialSetup.readyForAutoApply).toBe(false);
    expect(initialSetup.missingSteps.length).toBeGreaterThan(0);

    // Complete Govind Tiwari profile + skills + preferences
    await dispatchIpc(runtime, 'profile:save', {
      fullName: 'Govind Tiwari',
      email: 'govindtripathi662@gmail.com',
      location: 'India',
      headline: 'B.Tech CS Student (2027) · Full-Stack Developer',
      summary: 'Fresher CS student building full-stack apps.',
      education: [
        {
          id: 'edu-1',
          school: 'B.Tech University',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
        },
      ],
      experience: [],
      preferences: {
        workAuthorization: 'Authorized in India',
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
    await dispatchIpc(runtime, 'skills:upsert', { name: 'TypeScript', category: 'Language', years: 0 });
    await dispatchIpc(runtime, 'skills:upsert', { name: 'React', category: 'Framework', years: 0 });
    await dispatchIpc(runtime, 'projects:create', {
      title: 'DevPulse',
      oneLineSummary: 'Real-time developer telemetry dashboard with React & TypeScript',
      description: 'Built end-to-end APIs and dashboard views.',
      techStack: ['TypeScript', 'React', 'Node.js'],
      highlights: ['Fast cold start under 200ms'],
      featured: true,
    });

    const readySetup = await dispatchIpc(runtime, 'setup:getStatus');
    expect(readySetup.readyForAutoApply).toBe(true);
    expect(readySetup.resumeUploaded).toBe(true);

    // Direct platform connections lifecycle
    const listBefore = await dispatchIpc(runtime, 'platforms:listConnections');
    expect(listBefore.connections.map((c) => c.platform)).toEqual([
      'linkedin',
      'workatastartup',
      'naukri',
      'foundit',
      'instahyre',
      'wellfound',
    ]);

    const connectedLinkedin = await dispatchIpc(runtime, 'platforms:confirmConnected', {
      platform: 'linkedin',
      accountHint: 'Govind Tiwari',
    });
    expect(connectedLinkedin.connected).toBe(true);
    expect(connectedLinkedin.status).toBe('connected');

    const setupAfterLogin = await dispatchIpc(runtime, 'setup:getStatus');
    expect(setupAfterLogin.platformsConnectedCount).toBe(1);

    const disconnected = await dispatchIpc(runtime, 'platforms:disconnect', { platform: 'linkedin' });
    expect(disconnected.connected).toBe(false);

    // Founder outreach signal extraction & strict hiring filter
    const sig = extractStartupSignalAndFounder({
      company: 'NovaStack',
      title: 'Software Engineer Intern',
      description:
        "I'm Priya Sharma, Co-Founder at NovaStack (YC S25). We're hiring a Software Engineer Intern skilled in TypeScript and React. Reach me at priya@novastack.io or https://www.linkedin.com/in/priya-sharma.",
      source: 'hn_who_is_hiring',
      url: 'https://news.ycombinator.com/item?id=12345',
      applyUrl: 'https://novastack.io/jobs/intern',
      applyEmail: '',
    });
    expect(sig.isStartup).toBe(true);
    expect(sig.ycBatch).toBe('YC S25');
    expect(sig.founderName).toBe('Priya Sharma');
    expect(sig.founderEmail).toBe('priya@novastack.io');
    expect(sig.founderLinkedinUrl).toBe('https://www.linkedin.com/in/priya-sharma');

    const nowIso = new Date().toISOString();
    await runtime.discoveryService.ingestNormalizedJobs([
      {
        source: 'hn_who_is_hiring',
        externalId: 'yc-novastack-1',
        title: 'Software Engineer Intern',
        company: 'NovaStack',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description:
          "I'm Priya Sharma, Co-Founder at NovaStack (YC S25). We're hiring a Software Engineer Intern skilled in TypeScript and React. Reach me at priya@novastack.io or https://www.linkedin.com/in/priya-sharma.",
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: 'USD',
        applyUrl: 'https://novastack.io/jobs/intern',
        applyEmail: 'priya@novastack.io',
        url: 'https://news.ycombinator.com/item?id=12345',
        postedAt: nowIso,
      },
      {
        // Senior startup role must NOT enter fresher Govind Tiwari's founder outreach queue
        source: 'hn_who_is_hiring',
        externalId: 'yc-senior-skip',
        title: 'Principal Infrastructure Architect',
        company: 'ScaleCore (YC W24)',
        location: 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: 'Seeking Principal Architect with 10+ years of experience. Email: founder@scalecore.dev',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: 'USD',
        applyUrl: 'https://scalecore.dev/careers',
        applyEmail: 'founder@scalecore.dev',
        url: 'https://scalecore.dev/careers',
        postedAt: nowIso,
      },
    ]);
    await runtime.matchingEngine.rescoreAll({ onlyStaleOrUnscored: false, useLlm: false });

    const discovered = await dispatchIpc(runtime, 'outreach:discoverFounders', {
      fetchLive: false,
      limit: 20,
    });
    expect(discovered.createdCount).toBe(1);
    expect(discovered.items).toHaveLength(1);
    const card = discovered.items[0];
    expect(card.company).toBe('NovaStack');
    expect(card.ycBatch).toBe('YC S25');
    expect(card.founderName).toBe('Priya Sharma');
    expect(card.linkedinConnectionNote.length).toBeLessThanOrEqual(300);
    expect(card.linkedinMessage).toContain('NovaStack');
    expect(card.emailBody).toContain('DevPulse');

    // Regenerate copy with custom angle
    const regenerated = await dispatchIpc(runtime, 'outreach:regenerateMessage', {
      outreachId: card.id,
      customNote: 'Excited about YC S25 developer tooling speed.',
    });
    expect(regenerated.linkedinMessage).toContain('YC S25 developer tooling speed');

    // Configure SMTP and send tailored founder email through rate limiter & audit log
    await dispatchIpc(runtime, 'settings:update', {
      smtpHost: 'smtp.example.com',
      smtpUser: 'govindtripathi662@gmail.com',
      smtpFromEmail: 'govindtripathi662@gmail.com',
    });
    await dispatchIpc(runtime, 'settings:setSecret', { key: 'smtp_password', value: 'test-pass' });

    const sent = await dispatchIpc(runtime, 'outreach:sendEmail', { outreachId: card.id });
    expect(sent.item.status).toBe('sent_email');
    expect(sent.transportUsed).toBe('smtp');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe('priya@novastack.io');

    const audit = await dispatchIpc(runtime, 'audit:list', { limit: 30 });
    expect(audit.entries.some((e) => e.actionType === 'founder_outreach' && e.status === 'succeeded')).toBe(
      true
    );
    expect(audit.entries.some((e) => e.actionType === 'platform_login')).toBe(true);

    // Custom YC startup outreach & Job-to-Founder handoff
    expect(
      sanitizeOutreachLocation(
        'Front-End + Mobile DeveloperVIVA Finance is looking for engineers in Atlanta, GA (In Person)'
      )
    ).toBe('Atlanta, GA (In Person)');
    expect(sanitizeOutreachLocation('Remote | Full-time We are hiring engineers across Europe')).toBe(
      'Remote'
    );

    const custom = await dispatchIpc(runtime, 'outreach:createCustom', {
      company: 'LaunchGrid',
      roleTitle: 'Software Engineer Intern',
      ycBatch: 'YC W26',
      location: 'Remote',
      founderName: 'Ananya Verma',
      founderEmail: 'ananya@launchgrid.dev',
      companyContext: 'Building developer infrastructure for instant preview deployments.',
    });
    expect(custom.company).toBe('LaunchGrid');
    expect(custom.ycBatch).toBe('YC W26');
    expect(custom.startupTag).toBe('YC Startup');
    expect(custom.linkedinConnectionNote.length).toBeLessThanOrEqual(300);
    expect(custom.emailBody).toContain('DevPulse');

    const eligibleList = runtime.discoveryService.listJobs({ status: 'eligible', limit: 5 });
    expect(eligibleList.length).toBeGreaterThanOrEqual(1);
    const forJob = await dispatchIpc(runtime, 'outreach:createForJob', {
      jobId: eligibleList[0].id,
    });
    expect(forJob.jobId).toBe(eligibleList[0].id);
    expect(forJob.company).toBe(eligibleList[0].company);

    runtime.dbCtx.close();
  });
});
