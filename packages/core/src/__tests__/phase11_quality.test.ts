import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditResumeQuality,
  buildContactDiscoveryLinks,
  buildGmailComposeUrl,
  buildMailtoUrl,
  buildPersonaOutreachDraft,
  DEFAULT_CANDIDATE_PROFILE,
  gradeColdOutreachEmail,
  type CandidateProfile,
  type SkillRecord,
} from '@autoapply/shared';
import { createCoreRuntime } from '../runtime';
import { jobsTable } from '../db/schema';
import { DocumentGeneratorService } from '../documents/documentGeneratorService';
import {
  groupSkillsForResume,
  highlightBulletImpactHtml,
  renderResumeHtml,
  renderResumePlainText,
} from '../documents/templates';
import {
  cleanEducationItem,
  formatCandidateDisplayName,
  parseProjectsFromLines,
  reassembleShatteredResumeProjects,
} from '../vault/resumeParser';
import {
  detectJobSeniority,
  detectPrimaryStackTitleMismatch,
  detectRegionalRestrictionMismatch,
  evaluateHardFilters,
  extractYearsRangeFromText,
} from '../discovery/hardFilter';

function makeFresherProfile(): CandidateProfile {
  return {
    ...DEFAULT_CANDIDATE_PROFILE,
    fullName: 'GOVIND TRIPATHI',
    email: 'govindtripathi62@gmail.com',
    phone: '+91 9699124496',
    location: 'India',
    headline: 'Software Engineer Intern · Software Engineer',
    summary:
      'Final-year B.Tech Computer Science student (graduating May 2027) and full-stack AI engineer seeking SDE, full-stack and Generative AI internship or entry-level roles. Has shipped a 29-route production Next.js platform with LLM features, and built agentic AI systems with MCP servers, RAG, multi-agent workflows and human-in-the-loop safeguards, plus a Scikit-Learn classifier. Strong in data structures, algorithms and SQL.',
    linkedinUrl: 'https://linkedin.com/in/govind-t-35360a290',
    githubUrl: 'https://github.com/GovindTripathi22',
    education: [
      {
        id: 'edu-1',
        school:
          'Prof. Ram Meghe Institute of Technology & Research, Amravati. Coursework: DBMS, DSA, OOP (Java), Operating Systems,',
        degree: 'Bachelor',
        field: 'Computer Science',
        startDate: '2023',
        endDate: '2027',
        gpa: '',
      },
    ],
    experience: [],
    preferences: {
      ...DEFAULT_CANDIDATE_PROFILE.preferences,
      targetRoles: ['Software Engineer Intern', 'Software Engineer', 'Full-Stack Developer', 'AI Engineer'],
      remotePreference: 'any',
    },
  };
}

function makeSkills(): SkillRecord[] {
  const now = new Date().toISOString();
  const raw: Array<[string, SkillRecord['category'], number]> = [
    ['Python', 'Language', 1],
    ['TypeScript', 'Language', 1],
    ['JavaScript', 'Language', 1],
    ['Java', 'Language', 1],
    ['SQL', 'Database', 1],
    ['React', 'Framework', 1],
    ['Next.js', 'Framework', 1],
    ['Node.js', 'Framework', 1],
    ['Tailwind CSS', 'Framework', 1],
    ['Tailwind', 'Framework', 1],
    ['LLM', 'AI / ML', 1],
    ['RAG', 'AI / ML', 1],
    ['Deep Learning', 'AI / ML', 1],
    ['Git', 'Tools', 1],
    ['GitHub', 'Tools', 1],
  ];
  return raw.map(([name, category, years], idx) => ({
    id: idx + 1,
    name,
    category,
    years,
    hasEmbedding: false,
    updatedAt: now,
  }));
}

test('formatCandidateDisplayName and cleanEducationItem sanitize PDF header and coursework artifacts', () => {
  assert.equal(formatCandidateDisplayName('GOVIND TRIPATHI'), 'Govind Tripathi');
  assert.equal(formatCandidateDisplayName('Alex McDonald'), 'Alex McDonald');

  const cleaned = cleanEducationItem(
    {
      id: 'edu-1',
      school:
        'Prof. Ram Meghe Institute of Technology & Research, Amravati. Coursework: DBMS, DSA, OOP (Java), Operating Systems,',
      degree: 'Bachelor',
      field: 'Computer Science',
      startDate: '2023',
      endDate: '2027',
      gpa: '',
    },
    'Final-year B.Tech Computer Science student'
  );

  assert.equal(cleaned.school, 'Prof. Ram Meghe Institute of Technology & Research, Amravati');
  assert.equal(cleaned.degree, 'B.Tech');
  assert.equal(cleaned.coursework, 'DBMS, DSA, OOP (Java), Operating Systems');
});

test('reassembleShatteredResumeProjects reconstructs 13 broken PDF fragments into 5 intact projects', () => {
  const shattered = [
    {
      title: '1. Voyage - AI Travel Planning Platform GitHub',
      oneLineSummary: 'Next.js 15, TypeScript, Gemini 2.5 Flash, SLM, OpenStreetMap, Vercel Cron, MCP, Tailwind CSS',
      detailedDescription:
        'Next.js 15, TypeScript, Gemini 2.5 Flash, SLM, OpenStreetMap, Vercel Cron, MCP, Tailwind CSS\nShipped a full-stack platform with 29 production routes: Gemini 2.5 Flash itineraries with a fallback engine, an offline-capable',
      sourceType: 'resume',
    },
    {
      title: 'small language model chatbot, and unsafe-destination risk detection; most features work offline.',
      oneLineSummary: 'Built a railway waitlist rescue engine (GNWL, CKWL, RLWL odds with bus and cab fallbacks), a cron-based Trip Guardian',
      detailedDescription:
        'Built a railway waitlist rescue engine (GNWL, CKWL, RLWL odds with bus and cab fallbacks), a cron-based Trip Guardian\nwith 3-tier recovery plans, a hidden-gems engine (Haversine proximity, 11-dimension vibe vectors) and a 7-tool MCP server.',
      sourceType: 'resume',
    },
    {
      title: '2. Parishad - Autonomous Company Brain & Decision Ledger GitHub',
      oneLineSummary: 'Python, LLM Structured Outputs, SQL + Vector Storage, REST APIs, Webhooks, Multi-Agent',
      detailedDescription:
        'Python, LLM Structured Outputs, SQL + Vector Storage, REST APIs, Webhooks, Multi-Agent\nBuilt a decision-memory system ingesting PRs, post-mortems and threads from 4 sources (GitHub, Slack, Linear/Jira, Google',
      sourceType: 'resume',
    },
    {
      title: 'Drive) via REST APIs and webhooks, with an LLM filter keeping only durable decisions.',
      oneLineSummary: 'Designed a 3-stage Council of Agents loop (first opinions, cross-review, synthesis) that checks groundedness against live',
      detailedDescription:
        'Designed a 3-stage Council of Agents loop (first opinions, cross-review, synthesis) that checks groundedness against live',
      sourceType: 'resume',
    },
    {
      title: 'code and docs; no change publishes without human approval.',
      oneLineSummary: '3. Sarthi - Supply Chain & Vendor Disruption Resolver GitHub',
      detailedDescription: '3. Sarthi - Supply Chain & Vendor Disruption Resolver GitHub',
      sourceType: 'resume',
    },
    {
      title: 'Python Microservices, LlamaIndex, FAISS / Weaviate, SQL, REST APIs, AI Agents',
      oneLineSummary: 'Built a live risk monitor joining Python microservices, weather/news feeds, carrier tracking APIs and a SQL inventory',
      detailedDescription:
        'Built a live risk monitor joining Python microservices, weather/news feeds, carrier tracking APIs and a SQL inventory',
      sourceType: 'resume',
    },
    {
      title: 'database, plus a contract/SLA RAG assistant with source-grounded citations.',
      oneLineSummary: 'Built an agent that simulates disruption impact, ranks alternative suppliers by cost and lead time, and prepares an action',
      detailedDescription:
        'Built an agent that simulates disruption impact, ranks alternative suppliers by cost and lead time, and prepares an action',
      sourceType: 'resume',
    },
    {
      title: 'bundle within budget guardrails.',
      oneLineSummary: '4. Sahyatri - Offline-First Group Travel Companion GitHub',
      detailedDescription: '4. Sahyatri - Offline-First Group Travel Companion GitHub',
      sourceType: 'resume',
    },
    {
      title: 'Next.js 14, React 18, TypeScript, Tailwind CSS, Firebase Auth, Web Speech API',
      oneLineSummary: 'Built a client-side voice copilot (intents resolved in under 15 ms, no cloud LLM cost) and role-based planner, senior and kid',
      detailedDescription:
        'Built a client-side voice copilot (intents resolved in under 15 ms, no cloud LLM cost) and role-based planner, senior and kid',
      sourceType: 'resume',
    },
    {
      title: 'modes using Firebase Auth.',
      oneLineSummary: 'Implemented a debt minimizer settling group expenses in at most N-1 transfers, and a Quadratic Voting + Borda Count',
      detailedDescription:
        'Implemented a debt minimizer settling group expenses in at most N-1 transfers, and a Quadratic Voting + Borda Count',
      sourceType: 'resume',
    },
    {
      title: 'mechanism for group decisions.',
      oneLineSummary: '5. TripShield - Travel Disruption Triage Platform GitHub',
      detailedDescription: '5. TripShield - Travel Disruption Triage Platform GitHub',
      sourceType: 'resume',
    },
    {
      title: 'Python, Scikit-Learn, React, TypeScript, Vite',
      oneLineSummary: 'Trained a Scikit-Learn multi-class classifier on historical delay data, evaluated with precision, recall and confusion matrices;',
      detailedDescription:
        'Trained a Scikit-Learn multi-class classifier on historical delay data, evaluated with precision, recall and confusion matrices;',
      sourceType: 'resume',
    },
    {
      title: 'built a DAG model of ripple effects across flights, hotels and transfers.',
      oneLineSummary: '',
      detailedDescription: '',
      sourceType: 'resume',
    },
  ];

  const rebuilt = reassembleShatteredResumeProjects(shattered);
  assert.ok(rebuilt, 'should detect and reassemble shattered projects');
  assert.equal(rebuilt.length, 5);
  assert.equal(rebuilt[0].title, 'Voyage - AI Travel Planning Platform');
  assert.equal(rebuilt[1].title, 'Parishad - Autonomous Company Brain & Decision Ledger');
  assert.equal(rebuilt[2].title, 'Sarthi - Supply Chain & Vendor Disruption Resolver');
  assert.equal(rebuilt[3].title, 'Sahyatri - Offline-First Group Travel Companion');
  assert.equal(rebuilt[4].title, 'TripShield - Travel Disruption Triage Platform');

  // Verify Voyage bullets were cleanly merged and tech stack separated
  assert.ok(rebuilt[0].techStackTags.includes('Next.js 15'));
  assert.ok(rebuilt[0].techStackTags.includes('MCP'));
  assert.match(rebuilt[0].detailedDescription, /29 production routes.*most features work offline\./);
  assert.match(rebuilt[0].detailedDescription, /railway waitlist rescue engine.*7-tool MCP server\./);
  assert.doesNotMatch(rebuilt[0].detailedDescription, /^Next\.js 15, TypeScript/);

  // Verify TripShield wrapped clause merged into single sentence
  assert.match(
    rebuilt[4].detailedDescription,
    /Scikit-Learn multi-class classifier.*built a DAG model of ripple effects/
  );
});

test('extractYearsRangeFromText catches real-world JD phrasings and ignores unrelated years', () => {
  assert.equal(
    extractYearsRangeFromText('Required Qualifications: Experience: 4+ years in offensive security').minYears,
    4
  );
  assert.equal(
    extractYearsRangeFromText('What you need: 5+ years in engineering, DevRel, or DX roles').minYears,
    5
  );
  assert.equal(
    extractYearsRangeFromText('3+ years supporting the audit lifecycle for SOC 2').minYears,
    3
  );
  assert.equal(
    extractYearsRangeFromText('Proficiency in Python or Go [3yrs]. Experience with Git.').minYears,
    3
  );
  assert.equal(
    extractYearsRangeFromText('You have 3+ years of AV experience and have delivered AV projects').minYears,
    3
  );
  assert.equal(
    extractYearsRangeFromText('Minimum of 2 years building web applications').minYears,
    2
  );
  assert.equal(
    extractYearsRangeFromText('Our company was founded 12 years ago. Residency in the US for the last 3 consecutive years.').minYears,
    null
  );
});

test('evaluateHardFilters strictly filters senior, experienced-only, and unrelated roles for freshers', () => {
  const profile = makeFresherProfile();
  const skills = makeSkills();
  const baseJob = {
    company: 'Acme Tech',
    location: 'Remote',
    remoteFlag: true,
    remoteType: 'remote' as const,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: 'USD',
    applyUrl: 'https://boards.greenhouse.io/acme/jobs/123',
    source: 'greenhouse',
    postedAt: new Date().toISOString(),
  };

  // Must REJECT experienced-only Databricks AI FDE
  const fde = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'AI Engineer – Forward Deployed Engineering (AI FDE)',
      description:
        '<p>This role is intended for experienced engineers with demonstrated industry experience designing GenAI apps. It is not intended for internship, new graduate, or entry-level applicants.</p>',
    },
    profile,
    skills,
  });
  assert.equal(fde.passed, false);

  // Must REJECT 5+ years DevRel
  const devrel = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'DevRel Engineer, Agentic Infrastructure',
      description: 'What you need: 5+ years in engineering, DevRel, or DX roles, with software you can point to.',
    },
    profile,
    skills,
  });
  assert.equal(devrel.passed, false);

  // Must REJECT Anthropic Research Resident targeting staff-level / technical founder
  const resident = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'Anthropic Research Resident',
      description:
        'You may be a professor in a quantitative discipline, a technical founder or a staff-level engineer and want to transition to AI safety.',
    },
    profile,
    skills,
  });
  assert.equal(resident.passed, false);

  // Must REJECT unrelated non-SWE families
  for (const badTitle of [
    '3P Revenue Accounting & Reporting',
    'GRC Analyst',
    'Customer Engineer, Enterprise',
    'Solutions Engineer, APAC',
    'Commercial Solutions Consultant',
    'Client Executive, SLED',
    'Analyst, Royalty Operations',
    'AV Engineer - Platform',
    'AI Trainer - Video Annotation',
    'Content Reviewer - United States',
    'Remote Office Assistant',
  ]) {
    const res = evaluateHardFilters({
      job: {
        ...baseJob,
        title: badTitle,
        description: 'Work with teams across the organization to deliver impact on projects.',
      },
      profile,
      skills,
    });
    assert.equal(res.passed, false, `Expected "${badTitle}" to be filtered out for CS fresher`);
  }

  // Must ACCEPT genuine entry/intern/fellowship roles
  const intern = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'Software Engineer Intern - Full Stack & AI',
      description: 'Build TypeScript, Next.js, and Python LLM features alongside mentors. Open to 2027 B.Tech students.',
    },
    profile,
    skills,
  });
  assert.equal(intern.passed, true, `Intern job should pass, got: ${intern.reasons.join('; ')}`);

  const fellows = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'Anthropic Fellows Program, ML Systems & Reinforcement Learning',
      description:
        'The Anthropic Fellows Program is designed to foster AI research and engineering talent - regardless of previous experience. Strong Python and ML engineering skills.',
    },
    profile,
    skills,
  });
  assert.equal(fellows.passed, true, `Fellows Program should pass, got: ${fellows.reasons.join('; ')}`);

  assert.equal(detectJobSeniority('Software Engineer', 'Build React web apps with TypeScript.').level, 'unknown');
});

test('DocumentGeneratorService produces impressive, deduplicated, zero-fabrication tailored resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-phase11-'));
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
    runtime.profileVault.saveProfile(makeFresherProfile());
    for (const sk of makeSkills()) {
      await runtime.profileVault.upsertSkill({ name: sk.name, category: sk.category, years: sk.years });
    }

    const parsedProjects = parseProjectsFromLines([
      '1. Voyage - AI Travel Planning Platform GitHub',
      'Next.js 15, TypeScript, Gemini 2.5 Flash, SLM, OpenStreetMap, Vercel Cron, MCP, Tailwind CSS',
      'Shipped a full-stack platform with 29 production routes: Gemini 2.5 Flash itineraries with a fallback engine, an offline-capable',
      'small language model chatbot, and unsafe-destination risk detection; most features work offline.',
      'Built a railway waitlist rescue engine (GNWL, CKWL, RLWL odds with bus and cab fallbacks), a cron-based Trip Guardian',
      'with 3-tier recovery plans, a hidden-gems engine (Haversine proximity, 11-dimension vibe vectors) and a 7-tool MCP server.',
      '2. Parishad - Autonomous Company Brain & Decision Ledger GitHub',
      'Python, LLM Structured Outputs, SQL + Vector Storage, REST APIs, Webhooks, Multi-Agent',
      'Built a decision-memory system ingesting PRs, post-mortems and threads from 4 sources via REST APIs and webhooks.',
      'Designed a 3-stage Council of Agents loop checking groundedness against live code and docs with human approval.',
    ]);
    for (const p of parsedProjects) {
      await runtime.projectVault.createProject(p);
    }

    const now = new Date().toISOString();
    const insertedJob = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        jobHash: 'test-intern-ai-1',
        externalId: 'ext-1',
        source: 'greenhouse',
        title: 'Software Engineer Intern - Full-Stack & AI',
        company: 'Acme AI',
        location: 'Remote',
        remoteFlag: 1,
        remoteType: 'remote',
        description:
          'We are hiring a Software Engineer Intern to build Next.js, TypeScript, React, Python, SQL, RAG, and LLM agent workflows. Open to B.Tech Computer Science students.',
        requirementsJson: '[]',
        url: 'https://boards.greenhouse.io/acmeai/jobs/1',
        canonicalUrl: 'https://boards.greenhouse.io/acmeai/jobs/1',
        applyUrl: 'https://boards.greenhouse.io/acmeai/jobs/1',
        applyMethod: 'external_form',
        applyEmail: '',
        postedAt: now,
        discoveredAt: now,
        lastCheckedAt: now,
        status: 'eligible',
        hardFilterPassed: 1,
        hardFilterReasonsJson: '[]',
        matchScore: 92,
      })
      .returning()
      .get();

    const version = await runtime.documentGenerator.generateForJob({ jobId: insertedJob.id, templateId: 'classic-ats' });

    assert.equal(version.resumeContent.fullName, 'Govind Tripathi');
    assert.doesNotMatch(version.resumeContent.summary, /with 1 years/i);
    assert.match(version.resumeContent.summary, /\.$/);
    assert.equal(version.resumeContent.education[0].school, 'Prof. Ram Meghe Institute of Technology & Research, Amravati');
    assert.equal(version.resumeContent.education[0].degree, 'B.Tech');
    assert.equal(
      version.resumeContent.education[0].coursework,
      'DBMS, DSA, OOP (Java), Operating Systems'
    );
    assert.equal(version.resumeContent.projects.length, 2);
    assert.equal(version.resumeContent.projects[0].title, 'Voyage - AI Travel Planning Platform');
    assert.ok(
      !version.resumeContent.projects[0].bullets.some((b) => /^Architected next\.js 15/i.test(b)),
      'Should never prepend action verb onto tech stack line'
    );
    assert.equal(version.truthfulness.passed, true, `Truthfulness failed: ${JSON.stringify(version.truthfulness.violations)}`);
    assert.ok(version.atsScore >= 88, `Expected ATS score >= 88, got ${version.atsScore}`);

    const html = renderResumeHtml(version.resumeContent, 'classic-ats');
    assert.ok(html.includes('Technical Skills'));
    assert.ok(html.includes('Relevant Coursework:'));
    assert.ok(!/<table|<img|<svg/i.test(html), 'ATS HTML must remain single-column without tables/images/SVGs');

    const grouped = groupSkillsForResume(['Python', 'TypeScript', 'Tailwind', 'Tailwind CSS', 'React', 'LLM', 'SQL']);
    const flatGrouped = grouped.flatMap((g) => g.items);
    assert.ok(flatGrouped.includes('Tailwind CSS'));
    assert.ok(!flatGrouped.includes('Tailwind'), 'Duplicate Tailwind alias should be removed');

    const plain = renderResumePlainText(version.resumeContent);
    assert.ok(plain.includes('Relevant Coursework: DBMS, DSA, OOP (Java), Operating Systems'));
  } finally {
    runtime.dbCtx.sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('regional restriction, primary stack lock, and non-Latin title filters reject mismatched roles', () => {
  const profile = makeFresherProfile();
  const skills = makeSkills();
  const baseJob = {
    company: 'GlobalTech',
    location: 'Remote',
    remoteFlag: true,
    remoteType: 'remote' as const,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: 'USD',
    applyUrl: 'https://boards.greenhouse.io/globaltech/jobs/999',
    source: 'greenhouse',
    postedAt: new Date().toISOString(),
  };

  assert.ok(
    detectRegionalRestrictionMismatch(
      'Software Engineer (Remote Eligible in Bulgaria)',
      'Remote',
      profile
    ),
    'Should reject Bulgaria-locked remote role for India candidate'
  );
  assert.ok(
    detectRegionalRestrictionMismatch('Full-Stack Engineer', 'Remote - LATAM Only', profile),
    'Should reject LATAM-only role for India candidate'
  );
  assert.equal(
    detectRegionalRestrictionMismatch('Software Engineer Intern', 'Remote (India / Global)', profile),
    null,
    'Should allow India/Global remote role'
  );

  assert.ok(
    detectPrimaryStackTitleMismatch(
      'Backend Engineer (Ruby), AI Engineering: AI Catalog',
      skills,
      profile
    ),
    'Should reject Ruby-locked role when candidate has no Ruby skill'
  );
  assert.ok(
    detectPrimaryStackTitleMismatch('PHP / Laravel Web Developer', skills, profile),
    'Should reject PHP/Laravel role when candidate has no PHP skill'
  );
  assert.equal(
    detectPrimaryStackTitleMismatch('Full-Stack Software Engineer (TypeScript & Python)', skills, profile),
    null,
    'Should allow TypeScript & Python role matching candidate stack'
  );

  const nonLatin = evaluateHardFilters({
    job: {
      ...baseJob,
      title: 'デリバリーソリューションアーキテクト',
      description: 'Databricks engineering role in Tokyo.',
    },
    profile,
    skills,
  });
  assert.equal(nonLatin.passed, false, 'Non-Latin Japanese job title should be filtered out');
});

test('highlightBulletImpactHtml subtly bolds verified metrics without modifying text or breaking escaping', () => {
  const raw =
    'Shipped a full-stack platform with 29 production routes, intents resolved in under 15 ms, a 3-stage Council of Agents loop, N-1 transfers, and a 7-tool MCP server (<script>alert(1)</script>).';
  const html = highlightBulletImpactHtml(raw);

  assert.ok(html.includes('<strong class="metric">29 production routes</strong>'));
  assert.ok(html.includes('<strong class="metric">under 15 ms</strong>'));
  assert.ok(html.includes('<strong class="metric">3-stage</strong>'));
  assert.ok(html.includes('<strong class="metric">7-tool</strong>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

  const stripped = html
    .replace(/<strong class="metric">|<\/strong>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  assert.equal(stripped, raw, 'Metric bolding must never alter a single character of truth');
});

test('auditResumeQuality computes accurate grade, metrics ratio, and flags weak verb openers', () => {
  const strongAudit = auditResumeQuality(
    {
      fullName: 'Govind Tripathi',
      headline: 'Software Engineer',
      email: 'govind@example.com',
      phone: '+91 9699124496',
      location: 'India',
      links: ['https://github.com/GovindTripathi22', 'https://linkedin.com/in/govind'],
      summary:
        'Final-year B.Tech Computer Science student and full-stack AI engineer shipping production TypeScript, Next.js, and Python LLM systems.',
      skills: ['TypeScript', 'Python', 'React', 'Next.js', 'SQL', 'LLM'],
      experience: [],
      projects: [
        {
          projectId: 1,
          title: 'Voyage - AI Travel Planning Platform',
          role: 'Creator',
          startDate: '',
          endDate: '',
          githubUrl: '',
          demoUrl: '',
          techStackTags: ['Next.js 15', 'TypeScript', 'MCP'],
          bullets: [
            'Shipped a full-stack platform with 29 production routes and Gemini 2.5 Flash itineraries with fallback handling.',
            'Built a 7-tool MCP server and cron-based Trip Guardian with 3-tier recovery plans.',
          ],
        },
        {
          projectId: 2,
          title: 'Sahyatri - Offline-First Group Travel Companion',
          role: 'Creator',
          startDate: '',
          endDate: '',
          githubUrl: '',
          demoUrl: '',
          techStackTags: ['React', 'TypeScript'],
          bullets: [
            'Built a client-side voice copilot resolving intents in under 15 ms with zero cloud LLM cost.',
            'Implemented a debt minimizer settling group expenses in at most N-1 transfers.',
          ],
        },
      ],
      education: [
        {
          id: 'edu-1',
          school: 'PRMITR Amravati',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
          gpa: '',
        },
      ],
      certifications: [],
    },
    {
      score: 94,
      breakdown: {
        keywordCoverage: 92,
        sectionPresence: 100,
        parseability: 100,
        lengthFit: 100,
        dateConsistency: 100,
        contactDetection: 100,
        stuffingPenalty: 0,
      },
      matchedKeywords: ['TypeScript', 'Python', 'React', 'Next.js', 'SQL'],
      missingKeywords: [],
      parsedSections: ['Summary', 'Technical Skills', 'Projects', 'Education'],
      pageCount: 1,
      allowedPages: 1,
      fixes: [],
      extractedTextPreview: '',
    }
  );

  assert.equal(strongAudit.grade, 'A+');
  assert.equal(strongAudit.quantifiedRatio, 100);
  assert.equal(strongAudit.actionVerbRatio, 100);
  assert.equal(strongAudit.weakVerbBullets.length, 0);

  const weakAudit = auditResumeQuality(
    {
      fullName: 'Test User',
      headline: 'Developer',
      email: 'test@example.com',
      phone: '',
      location: 'Remote',
      links: [],
      summary: 'Short summary',
      skills: ['JavaScript'],
      experience: [],
      projects: [
        {
          projectId: 1,
          title: 'Demo',
          role: 'Dev',
          startDate: '',
          endDate: '',
          githubUrl: '',
          demoUrl: '',
          techStackTags: ['JS'],
          bullets: ['Worked on frontend components.', 'Helped with backend tasks.'],
        },
      ],
      education: [],
      certifications: [],
    },
    {
      score: 68,
      breakdown: {
        keywordCoverage: 50,
        sectionPresence: 70,
        parseability: 100,
        lengthFit: 100,
        dateConsistency: 100,
        contactDetection: 70,
        stuffingPenalty: 0,
      },
      matchedKeywords: ['JavaScript'],
      missingKeywords: ['TypeScript', 'React'],
      parsedSections: ['Projects'],
      pageCount: 1,
      allowedPages: 1,
      fixes: [],
      extractedTextPreview: '',
    }
  );

  assert.equal(weakAudit.weakVerbBullets.length, 2);
  assert.equal(weakAudit.quantifiedRatio, 0);
  assert.ok(['B', 'C'].includes(weakAudit.grade));
});

test('Founder & HR outreach personas, quality grader, and Gmail/LinkedIn link builders work cleanly', () => {
  const founderDraft = buildPersonaOutreachDraft({
    persona: 'founder',
    company: 'Acme AI',
    ycBatch: 'YC W25',
    roleTitle: 'Software Engineer Intern',
    recipientName: 'Founding Team',
    companyFocus: 'autonomous developer workflows',
    candidateName: 'Govind Tripathi',
    eduLine: 'B.Tech Computer Science · Class of 2027',
    topSkills: 'TypeScript, Python, Next.js, LLMs',
    topProjectTitle: 'Voyage - AI Travel Planning Platform',
    topProjectSummary: '29-route production Next.js + Gemini + 7-tool MCP platform',
    email: 'govindtripathi62@gmail.com',
    githubUrl: 'https://github.com/GovindTripathi22',
  });

  const hrDraft = buildPersonaOutreachDraft({
    persona: 'hr_recruiter',
    company: 'Acme AI',
    roleTitle: 'Software Engineer Intern',
    recipientName: 'Founding Team',
    candidateName: 'Govind Tripathi',
    eduLine: 'B.Tech Computer Science · Class of 2027',
    topSkills: 'TypeScript, Python, Next.js, LLMs',
    topProjectTitle: 'Voyage',
    topProjectSummary: '29-route Next.js AI platform',
    email: 'govindtripathi62@gmail.com',
  });

  const followUp = buildPersonaOutreachDraft({
    persona: 'followup',
    company: 'Acme AI',
    roleTitle: 'Software Engineer Intern',
    candidateName: 'Govind Tripathi',
    eduLine: 'B.Tech CS',
    topSkills: 'TypeScript, Python',
    topProjectTitle: 'Voyage',
  });

  assert.ok(!founderDraft.emailBody.includes('100% hands-on'), 'Should eliminate robotic boilerplate');
  assert.ok(hrDraft.emailBody.includes('Acme AI Talent Team'));
  assert.ok(followUp.emailSubject.startsWith('Re:'));

  const grade = gradeColdOutreachEmail({
    subject: founderDraft.emailSubject,
    body: founderDraft.emailBody,
    company: 'Acme AI',
    roleTitle: 'Software Engineer Intern',
  });
  assert.equal(grade.grade, 'A+', `Expected A+ cold email grade, got ${grade.grade}: ${JSON.stringify(grade.checks)}`);

  const links = buildContactDiscoveryLinks({
    company: 'Databricks',
    jobUrl: 'https://boards.greenhouse.io/databricks/jobs/123',
  });
  assert.equal(links.companyDomain, 'databricks.com');
  assert.ok(links.hrLinkedinSearch.includes('technical%20recruiter'));
  assert.ok(links.founderLinkedinSearch.includes('founder'));

  const gmailUrl = buildGmailComposeUrl({
    to: 'founders@acme.ai',
    subject: founderDraft.emailSubject,
    body: founderDraft.emailBody,
  });
  assert.ok(gmailUrl.startsWith('https://mail.google.com/mail/?view=cm&fs=1&'));
  assert.ok(gmailUrl.includes('to=founders%40acme.ai'));

  const mailto = buildMailtoUrl({
    to: 'founders@acme.ai',
    subject: 'Hello',
    body: 'Body text',
  });
  assert.ok(mailto.startsWith('mailto:founders%40acme.ai?subject=Hello'));
});
