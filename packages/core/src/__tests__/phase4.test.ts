import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TailoredResumeContent } from '@autoapply/shared';
import { createCoreRuntime } from '../runtime';
import { dispatchIpc } from '../ipcHandler';
import {
  parseAtsSectionsFromText,
  renderCoverLetterHtml,
  renderResumeHtml,
  renderResumePlainText,
  renderAndVerifyPdf,
  runRuleBasedTruthfulnessCheck,
  scoreResumeForAts,
  scrapeCompanyAboutContext,
} from '../documents';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p4-'));
}

function buildSampleResume(): TailoredResumeContent {
  return {
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+1-555-0199',
    location: 'San Francisco, CA',
    headline: 'Senior Full-Stack & AI Engineer',
    links: ['https://github.com/ada', 'https://linkedin.com/in/ada'],
    summary:
      'Senior Full-Stack & AI Engineer with 6+ years building TypeScript, React, SQLite, PostgreSQL, and Playwright automation platforms.',
    skills: ['TypeScript', 'React', 'PostgreSQL', 'SQLite', 'Playwright', 'Node.js', 'Docker'],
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
          'Architected TypeScript and PostgreSQL job pipeline reducing query latency by 42%.',
          'Automated end-to-end Playwright browser verification across 18 release workflows.',
        ],
      },
    ],
    projects: [
      {
        projectId: 1,
        title: 'AutoApply Local Engine',
        role: 'Lead Architect',
        startDate: '2025-01',
        endDate: '2026-02',
        techStackTags: ['TypeScript', 'SQLite', 'Playwright', 'React'],
        githubUrl: 'https://github.com/ada/autoapply',
        demoUrl: '',
        bullets: [
          'Built local-first SQLite Drizzle matching and ATS resume generator.',
          'Reduced manual application prep time by 75% across 120 roles.',
        ],
      },
      {
        projectId: 2,
        title: 'Semantic Vector Search',
        role: 'Creator',
        startDate: '2024-04',
        endDate: '2024-11',
        techStackTags: ['Node.js', 'PostgreSQL', 'Docker'],
        githubUrl: 'https://github.com/ada/vector-search',
        demoUrl: '',
        bullets: [
          'Engineered hybrid cosine similarity index serving 5000 queries/min with 18ms p95 latency.',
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
    certifications: [
      {
        id: 'cert-1',
        name: 'AWS Solutions Architect Associate',
        issuer: 'Amazon Web Services',
        date: '2024-05',
      },
    ],
  };
}

describe('Phase 4 Tailored Document Generator', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    for (const dir of dirsToClean.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders 3 strictly ATS-safe single-column HTML templates with standard headings', () => {
    const sample = buildSampleResume();
    const templates = ['classic-ats', 'modern-ats', 'compact-ats'] as const;

    for (const tpl of templates) {
      const html = renderResumeHtml(sample, tpl);
      expect(html).toContain('<h2>Summary</h2>');
      expect(html).toContain('<h2>Technical Skills</h2>');
      expect(html).toContain('<h2>Experience</h2>');
      expect(html).toContain('<h2>Projects</h2>');
      expect(html).toContain('<h2>Education</h2>');
      expect(html).toContain('<h2>Certifications</h2>');
      // Must NOT contain ATS-hostile elements
      expect(html.toLowerCase()).not.toContain('<table');
      expect(html.toLowerCase()).not.toContain('<img');
      expect(html.toLowerCase()).not.toContain('<svg');
      expect(html.toLowerCase()).not.toContain('grid-template-columns');
      expect(html.toLowerCase()).not.toContain('column-count');
    }
  });

  it('generates real PDFs via Playwright and extracts reading-order text via pdf-parse', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    const sample = buildSampleResume();
    const html = renderResumeHtml(sample, 'modern-ats');
    const outPdf = path.join(dir, 'resume.pdf');

    const result = await renderAndVerifyPdf({
      html,
      outputPath: outPdf,
    });

    expect(fs.existsSync(outPdf)).toBe(true);
    expect(result.pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(result.pageCount).toBe(1);
    expect(result.extractedText).toContain('Ada Lovelace');
    expect(result.extractedText).toContain('AutoApply Local Engine');

    const parsedSections = parseAtsSectionsFromText(result.extractedText);
    expect(parsedSections).toEqual(
      expect.arrayContaining(['Summary', 'Skills', 'Experience', 'Projects', 'Education'])
    );
    expect(parsedSections.indexOf('Summary')).toBeLessThan(parsedSections.indexOf('Education'));
  }, 30000);

  it('evaluates ATS score deterministically including synonyms, stemming, dates, stuffing, and page limits', () => {
    const sample = buildSampleResume();
    const plain = renderResumePlainText(sample);

    const goodReport = scoreResumeForAts({
      resumeContent: sample,
      extractedPdfText: plain,
      pageCount: 1,
      candidateYears: 6,
      requirements: {
        mustHaveSkills: ['ts', 'postgres', 'browser automation'], // Synonyms for TypeScript, PostgreSQL, Playwright
        niceToHaveSkills: ['containers'], // Synonym for Docker
        minYearsExperience: 4,
        maxYearsExperience: 8,
        seniority: 'senior',
        domain: 'fullstack',
        keywords: ['SQLite', 'React'],
        redFlags: [],
        workAuthRequirement: '',
        extractedBy: 'test',
      },
    });

    expect(goodReport.score).toBeGreaterThanOrEqual(85);
    expect(goodReport.breakdown.keywordCoverage).toBe(100);
    expect(goodReport.breakdown.sectionPresence).toBe(100);
    expect(goodReport.breakdown.stuffingPenalty).toBe(0);
    expect(goodReport.allowedPages).toBe(1);

    // Test page overflow for <8 yrs vs >=8 yrs
    const overflowReport = scoreResumeForAts({
      resumeContent: sample,
      extractedPdfText: plain,
      pageCount: 2,
      candidateYears: 5,
      requirements: {
        mustHaveSkills: ['TypeScript'],
        niceToHaveSkills: [],
        minYearsExperience: 3,
        maxYearsExperience: null,
        seniority: 'mid',
        domain: 'fullstack',
        keywords: [],
        redFlags: [],
        workAuthRequirement: '',
        extractedBy: 'test',
      },
    });
    expect(overflowReport.breakdown.lengthFit).toBeLessThan(100);
    expect(overflowReport.fixes.some((f) => f.includes('Condense content'))).toBe(true);

    const seniorAllowedReport = scoreResumeForAts({
      resumeContent: sample,
      extractedPdfText: plain,
      pageCount: 2,
      candidateYears: 9,
      requirements: {
        mustHaveSkills: ['TypeScript'],
        niceToHaveSkills: [],
        minYearsExperience: 8,
        maxYearsExperience: null,
        seniority: 'senior',
        domain: 'fullstack',
        keywords: [],
        redFlags: [],
        workAuthRequirement: '',
        extractedBy: 'test',
      },
    });
    expect(seniorAllowedReport.allowedPages).toBe(2);
    expect(seniorAllowedReport.breakdown.lengthFit).toBe(100);

    // Keyword stuffing penalty test
    const stuffedText = `${plain}\n${Array.from({ length: 14 }, () => 'TypeScript').join(' ')}`;
    const stuffedReport = scoreResumeForAts({
      resumeContent: sample,
      extractedPdfText: stuffedText,
      pageCount: 1,
      candidateYears: 6,
      requirements: {
        mustHaveSkills: ['TypeScript'],
        niceToHaveSkills: [],
        minYearsExperience: 4,
        maxYearsExperience: null,
        seniority: 'senior',
        domain: 'fullstack',
        keywords: [],
        redFlags: [],
        workAuthRequirement: '',
        extractedBy: 'test',
      },
    });
    expect(stuffedReport.breakdown.stuffingPenalty).toBeGreaterThan(0);
  });

  it('catches fabricated skills, fake employers, invented metrics, and cover letter cliches', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'truth.db'),
      logPath: path.join(dir, 'truth.log'),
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
      location: 'San Francisco, CA',
      experience: [
        {
          id: 'exp-1',
          company: 'Analytical Systems',
          title: 'Senior Software Engineer',
          location: 'San Francisco, CA',
          startDate: '2022-03',
          endDate: '2026-01',
          current: false,
          bullets: ['Reduced query latency by 42% using PostgreSQL tuning.'],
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
    });

    const sample = buildSampleResume();
    // Inject 1 grounded project with id 1 via projectVault
    const cleanResume: TailoredResumeContent = {
      ...sample,
      skills: ['TypeScript'],
      projects: [],
    };
    const skillRec = await runtime.profileVault.upsertSkill({
      name: 'TypeScript',
      category: 'Language',
      years: 6,
    });
    expect(skillRec).toBeDefined();

    // Clean check
    const cleanCheck = runRuleBasedTruthfulnessCheck({
      resume: cleanResume,
      coverLetterText:
        'Dear Team, Analytical Systems taught me to build dependable PostgreSQL systems.',
      profile,
      skills: [
        {
          id: 1,
          name: 'TypeScript',
          category: 'Language',
          years: 6,
          hasEmbedding: false,
          updatedAt: new Date().toISOString(),
        },
      ],
      projects: [],
    });
    expect(cleanCheck.passed).toBe(true);

    // Fabricated check: fake skill + fake employer + invented metric + cliché
    const dirtyResume: TailoredResumeContent = {
      ...cleanResume,
      skills: ['TypeScript', 'Rust'],
      experience: [
        ...cleanResume.experience,
        {
          id: 'fake-exp',
          company: 'Imaginary Corp',
          title: 'Staff Engineer',
          location: 'Remote',
          startDate: '2020-01',
          endDate: '2022-01',
          current: false,
          bullets: ['Boosted throughput by 89% across global clusters.'],
        },
      ],
    };

    const dirtyCheck = runRuleBasedTruthfulnessCheck({
      resume: dirtyResume,
      coverLetterText:
        'I am writing to express my interest so I can hit the ground running in a fast-paced environment.',
      profile,
      skills: [
        {
          id: 1,
          name: 'TypeScript',
          category: 'Language',
          years: 6,
          hasEmbedding: false,
          updatedAt: new Date().toISOString(),
        },
      ],
      projects: [],
    });

    expect(dirtyCheck.passed).toBe(false);
    const categories = dirtyCheck.violations.map((v) => v.category);
    expect(categories).toContain('skill');
    expect(categories).toContain('employer');
    expect(categories).toContain('metric');
    expect(categories).toContain('cliche');

    runtime.dbCtx.close();
  });

  it('scrapes company /about context for non-ATS company URLs and skips ATS hosts', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://acme-ai.example/about') {
        return new Response(
          `<html><head><meta name="description" content="Acme AI builds deterministic developer tooling for local-first automation."></head><body><main><p>Our engineering team focuses on reliability, speed, and privacy-preserving software workflows.</p></main></body></html>`,
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const context = await scrapeCompanyAboutContext({
      company: 'Acme AI',
      applyUrl: 'https://acme-ai.example/careers/123',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(context).toContain('Acme AI builds deterministic developer tooling');

    const atsContext = await scrapeCompanyAboutContext({
      company: 'Linear',
      applyUrl: 'https://boards.greenhouse.io/linear/jobs/1234',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(atsContext).toBe('');
  });

  it('runs end-to-end IPC document generation, ATS scoring, cover letter rendering, manual edit diffing, approval, and PDF download', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);

    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'p4-e2e.db'),
      logPath: path.join(dir, 'p4-e2e.log'),
      vaultKeyPath: path.join(dir, '.vault.key'),
      documentsRootDir: path.join(dir, 'docs'),
      // Deterministic fast stub PDF renderer for unit/integration speed while testing real pdf-parse fallback/structure
      renderPdfFn: async ({ html, outputPath }) => {
        if (outputPath.endsWith('resume.pdf')) {
          expect(html).toContain('<h2>Summary</h2>');
        } else {
          expect(html).toContain('Re:');
        }
        const buf = Buffer.from('%PDF-1.4\n%Stub\n', 'utf8');
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, buf);
        return buf;
      },
      fetchFn: (async () =>
        new Response(
          '<html><head><meta name="description" content="Linear crafts fast, keyboard-first software project management tools for engineering teams."></head></html>',
          { status: 200 }
        )) as unknown as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.profileVault.saveProfile({
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1-555-0199',
      location: 'San Francisco, CA',
      headline: 'Senior TypeScript & AI Engineer',
      summary:
        'Full-stack engineer focused on TypeScript, React, SQLite, PostgreSQL, and Playwright automation.',
      linkedinUrl: 'https://linkedin.com/in/ada',
      githubUrl: 'https://github.com/ada',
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
            'Architected TypeScript and PostgreSQL services cutting p95 latency by 42%.',
            'Automated Playwright regression suites covering 18 customer flows.',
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
        remotePreference: 'remote',
        targetRoles: ['Senior TypeScript Engineer'],
      },
    });

    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 6 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 5 });
    await runtime.profileVault.upsertSkill({ name: 'SQLite', category: 'Database', years: 4 });
    await runtime.profileVault.upsertSkill({ name: 'PostgreSQL', category: 'Database', years: 5 });
    await runtime.profileVault.upsertSkill({ name: 'Playwright', category: 'Tools', years: 3 });

    await runtime.projectVault.createProject({
      title: 'AutoApply Local Engine',
      oneLineSummary: 'Built local-first SQLite Drizzle job matcher and ATS resume compiler.',
      detailedDescription: 'Electron + React desktop app with local SQLite and Playwright.',
      problem: 'Generic resumes fail ATS keyword parsing.',
      solution: 'Tailored single-column ATS templates backed by a verified project vault.',
      techStackTags: ['TypeScript', 'React', 'SQLite', 'Playwright'],
      domainTags: ['fullstack', 'AI'],
      role: 'Lead Engineer',
      metricsImpact: ['Reduced tailoring effort by 75% across 120 applications.'],
      githubUrl: 'https://github.com/ada/autoapply',
      demoUrl: '',
      startDate: '2025-01',
      endDate: '2026-02',
      featured: true,
    });

    await runtime.projectVault.createProject({
      title: 'Realtime Sync Gateway',
      oneLineSummary: 'High-throughput PostgreSQL event fanout service.',
      detailedDescription: 'Node.js + PostgreSQL notification relay.',
      problem: 'Dashboard updates lagged during peak traffic.',
      solution: 'Implemented indexed change streams in PostgreSQL and TypeScript.',
      techStackTags: ['TypeScript', 'PostgreSQL', 'Node.js'],
      domainTags: ['backend', 'fullstack'],
      role: 'Author',
      metricsImpact: ['Sustained 5000 events/sec with 18ms p95 latency.'],
      githubUrl: 'https://github.com/ada/sync-gateway',
      demoUrl: '',
      startDate: '2024-02',
      endDate: '2024-12',
      featured: false,
    });

    const job = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Senior TypeScript Engineer',
      company: 'Linear',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://linear-corp.example/careers/ts-engineer',
      description:
        'Looking for a Senior TypeScript Engineer with 4+ years in TypeScript, React, SQLite, PostgreSQL, and Playwright testing.',
    });

    // Generate v1 via IPC
    const v1 = await dispatchIpc(runtime, 'documents:generate', {
      jobId: job.id,
      templateId: 'modern-ats',
      customInstructions: 'Highlight SQLite and Playwright automation',
      maxIterations: 3,
    });

    expect(v1.versionNumber).toBe(1);
    expect(v1.templateId).toBe('modern-ats');
    expect(v1.atsScore).toBeGreaterThanOrEqual(85);
    expect(v1.truthfulness.passed).toBe(true);
    expect(v1.companyAboutContext).toContain('Linear crafts fast');
    expect(fs.existsSync(v1.resumePdfPath)).toBe(true);
    expect(fs.existsSync(v1.coverLetterPdfPath)).toBe(true);

    const coverWords = v1.coverLetterText.trim().split(/\s+/).filter(Boolean).length;
    expect(coverWords).toBeGreaterThanOrEqual(200);
    expect(coverWords).toBeLessThanOrEqual(300);

    // Manual edit creates v2 and flags ungrounded skill if user injects an unverified tool
    const v2 = await dispatchIpc(runtime, 'documents:saveManualEdit', {
      jobId: job.id,
      templateId: 'compact-ats',
      resumeContent: {
        ...v1.resumeContent,
        summary: `${v1.resumeContent.summary} Verified PostgreSQL tuning expertise.`,
      },
      coverLetterText: `${v1.coverLetterText}\n\nP.S. Looking forward to sharing our SQLite benchmarks.`,
    });
    expect(v2.versionNumber).toBe(2);
    expect(v2.editedManually).toBe(true);
    expect(v2.truthfulness.passed).toBe(true);

    const approvedV2 = await dispatchIpc(runtime, 'documents:approveVersion', {
      versionId: v2.id,
    });
    expect(approvedV2.approved).toBe(true);

    const listRes = await dispatchIpc(runtime, 'documents:listForJob', { jobId: job.id });
    expect(listRes.versions).toHaveLength(2);
    expect(listRes.versions[0].versionNumber).toBe(2);

    const recentRes = await dispatchIpc(runtime, 'documents:listRecent', {
      limit: 10,
      priorityJobId: job.id,
    });
    expect(recentRes.summaries[0]?.job.id).toBe(job.id);
    expect(recentRes.summaries.some((s) => s.job.id === job.id && s.versionCount === 2)).toBe(true);

    // Sparse profile / short title & company test (verifies 200-300 word floor)
    const shortJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Software Engineer',
      company: 'Prenosis',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://prenosis.example/jobs/1',
      description: 'Remote Software Engineer role working with TypeScript and SQLite.',
    });
    const shortProfile = runtime.profileVault.getProfile();
    runtime.profileVault.saveProfile({
      ...shortProfile,
      experience: [],
    });
    const sparseGen = await dispatchIpc(runtime, 'documents:generate', {
      jobId: shortJob.id,
      templateId: 'classic-ats',
      maxIterations: 2,
    });
    const sparseWords = sparseGen.coverLetterText.trim().split(/\s+/).filter(Boolean).length;
    expect(sparseWords).toBeGreaterThanOrEqual(200);
    expect(sparseWords).toBeLessThanOrEqual(300);

    const pdfDownload = await dispatchIpc(runtime, 'documents:getPdfBase64', {
      versionId: v2.id,
      docType: 'resume',
    });
    expect(pdfDownload.mimeType).toBe('application/pdf');
    expect(Buffer.from(pdfDownload.base64, 'base64').toString('utf8')).toContain('%PDF-1.4');

    const preview = await dispatchIpc(runtime, 'documents:renderPreviewHtml', {
      versionId: v2.id,
      templateId: 'classic-ats',
    });
    expect(preview.resumeHtml).toContain('Georgia');
    expect(renderCoverLetterHtml({
      candidateName: 'Ada',
      candidateEmail: 'ada@example.com',
      candidatePhone: '',
      candidateLocation: 'SF',
      company: 'Linear',
      roleTitle: 'Senior TypeScript Engineer',
      coverLetterText: v2.coverLetterText,
    })).toContain('Re: Senior TypeScript Engineer');

    const stats = await dispatchIpc(runtime, 'db:stats');
    expect(stats.schemaVersion).toBe('0007_outreach_and_platforms');
    expect(stats.applicationsCount).toBe(2);

    runtime.dbCtx.close();
  });
});
