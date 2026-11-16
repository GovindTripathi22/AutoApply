import fs from 'fs';
import path from 'path';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  TailoredResumeContentSchema,
  type AtsScoreReport,
  type CandidateProfile,
  type DocumentJobSummary,
  type DocumentVersionRecord,
  type ExtractedJobRequirements,
  type ProjectRecord,
  type ResumeTemplateId,
  type SelectedProjectMatch,
  type SkillRecord,
  type TailoredExperienceItem,
  type TailoredProjectItem,
  type TailoredResumeContent,
  type TruthfulnessCheckResult,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { applicationsTable, documentVersionsTable, jobsTable } from '../db/schema';
import { estimateCandidateYears } from '../discovery/hardFilter';
import { createLlmProvider, type LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { MatchingEngineService } from '../matching/matchingService';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
import { scoreResumeForAts } from './atsScorer';
import { scrapeCompanyAboutContext } from './companyScraper';
import { renderAndVerifyPdf, type HtmlToPdfRenderFn } from './pdfRenderer';
import {
  renderCoverLetterHtml,
  renderResumeHtml,
  renderResumePlainText,
} from './templates';
import { runRuleBasedTruthfulnessCheck, verifyTruthfulness } from './truthfulnessGuard';

const STRONG_ACTION_VERBS = [
  'Architected',
  'Engineered',
  'Built',
  'Implemented',
  'Delivered',
  'Optimized',
  'Automated',
  'Designed',
];

const LlmResumeRewriteSchema = z.object({
  summary: z.string(),
  skillsOrder: z.array(z.string()).default([]),
  experienceBullets: z
    .array(
      z.object({
        id: z.string(),
        bullets: z.array(z.string()),
      })
    )
    .default([]),
  projectBullets: z
    .array(
      z.object({
        projectId: z.number().int(),
        bullets: z.array(z.string()),
      })
    )
    .default([]),
});

const LlmCoverLetterSchema = z.object({
  coverLetterText: z.string(),
});

function ensureStrongBulletVerb(bullet: string, index: number): string {
  const trimmed = bullet.trim().replace(/^[-•*]\s*/, '');
  if (!trimmed) return '';
  if (/^[A-Z][a-z]+ed\b/.test(trimmed) || /^(Built|Led|Designed|Shipped|Created|Drove)\b/.test(trimmed)) {
    return trimmed;
  }
  const verb = STRONG_ACTION_VERBS[index % STRONG_ACTION_VERBS.length];
  const loweredFirst = trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
  return `${verb} ${loweredFirst}`;
}

function normalizeSkillOrder(
  candidateSkills: SkillRecord[],
  projects: ProjectRecord[],
  reqs: ExtractedJobRequirements
): string[] {
  const allCandidate = new Map<string, string>();
  for (const s of candidateSkills) {
    const k = s.name.trim().toLowerCase();
    if (k && !allCandidate.has(k)) allCandidate.set(k, s.name.trim());
  }
  for (const p of projects) {
    for (const tag of p.techStackTags) {
      const k = tag.trim().toLowerCase();
      if (k && !allCandidate.has(k)) allCandidate.set(k, tag.trim());
    }
  }

  const jdPriority = [
    ...reqs.mustHaveSkills,
    ...reqs.niceToHaveSkills,
    ...reqs.keywords,
  ].map((s) => s.trim().toLowerCase());

  const ordered: string[] = [];
  const used = new Set<string>();

  for (const jdTerm of jdPriority) {
    for (const [k, display] of allCandidate.entries()) {
      if (used.has(k)) continue;
      if (k === jdTerm || k.includes(jdTerm) || jdTerm.includes(k)) {
        ordered.push(display);
        used.add(k);
      }
    }
  }

  for (const [k, display] of allCandidate.entries()) {
    if (!used.has(k)) {
      ordered.push(display);
      used.add(k);
    }
  }

  return ordered.slice(0, 22);
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export class DocumentGeneratorService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly matchingEngine: MatchingEngineService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private readonly documentsRootDir: string;
  private readonly renderPdfFn?: HtmlToPdfRenderFn;
  private readonly fetchFn?: typeof fetch;
  private ollamaReachableCache: { url: string; ok: boolean; checkedAt: number } | null = null;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    projectVault: ProjectVaultService;
    matchingEngine: MatchingEngineService;
    rateLimiter: AuditAndRateLimiter;
    documentsRootDir?: string;
    renderPdfFn?: HtmlToPdfRenderFn;
    fetchFn?: typeof fetch;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.matchingEngine = options.matchingEngine;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
    this.renderPdfFn = options.renderPdfFn;
    this.fetchFn = options.fetchFn;
    this.documentsRootDir =
      options.documentsRootDir ?? path.resolve(path.dirname(this.dbPathHint()), 'documents');
  }

  private dbPathHint(): string {
    return path.resolve(process.cwd(), 'data', 'autoapply.db');
  }

  private async getActiveLlmIfReady(): Promise<LlmProvider | null> {
    const settings = this.settingsStore.getSettings();
    const providerId = settings.activeProvider;
    if (providerId === 'gemini' && !this.settingsStore.getSecret('gemini_api_key')) {
      return null;
    }
    if (providerId === 'groq' && !this.settingsStore.getSecret('groq_api_key')) {
      return null;
    }
    if (providerId === 'ollama') {
      const now = Date.now();
      const url = settings.ollamaBaseUrl;
      if (
        this.ollamaReachableCache &&
        this.ollamaReachableCache.url === url &&
        now - this.ollamaReachableCache.checkedAt < 15_000
      ) {
        if (!this.ollamaReachableCache.ok) return null;
      } else {
        try {
          const res = await (this.fetchFn ?? fetch)(`${url.replace(/\/+$/, '')}/api/tags`, {
            method: 'GET',
            signal: AbortSignal.timeout(500),
          });
          this.ollamaReachableCache = { url, ok: res.ok, checkedAt: now };
          if (!res.ok) return null;
        } catch {
          this.ollamaReachableCache = { url, ok: false, checkedAt: now };
          return null;
        }
      }
    }
    return createLlmProvider(providerId, this.settingsStore, { logger: this.logger });
  }

  private hydrateVersionRow(row: typeof documentVersionsTable.$inferSelect): DocumentVersionRecord {
    return {
      id: row.id,
      jobId: row.jobId,
      versionNumber: row.versionNumber,
      templateId: row.templateId as ResumeTemplateId,
      resumeContent: JSON.parse(row.resumeJson) as TailoredResumeContent,
      resumeHtml: row.resumeHtml,
      resumeText: row.resumeText,
      resumePdfPath: row.resumePdfPath,
      coverLetterText: row.coverLetterText,
      coverLetterHtml: row.coverLetterHtml,
      coverLetterPdfPath: row.coverLetterPdfPath,
      companyAboutContext: row.companyAboutContext,
      atsScore: Math.round(row.atsScore),
      atsReport: JSON.parse(row.atsReportJson) as AtsScoreReport,
      truthfulness: JSON.parse(row.truthfulnessJson) as TruthfulnessCheckResult,
      iterationsRun: row.iterationsRun,
      approved: Boolean(row.approved),
      editedManually: Boolean(row.editedManually),
      createdAt: row.createdAt,
    };
  }

  listForJob(jobId: number): DocumentVersionRecord[] {
    const rows = this.db
      .select()
      .from(documentVersionsTable)
      .where(eq(documentVersionsTable.jobId, jobId))
      .orderBy(desc(documentVersionsTable.versionNumber))
      .all();
    return rows.map((r) => this.hydrateVersionRow(r));
  }

  listRecent(limit = 200, priorityJobId?: number): DocumentJobSummary[] {
    const allJobs = this.db.select().from(jobsTable).orderBy(desc(jobsTable.id)).all();
    const eligibleJobs = allJobs.filter(
      (j) => j.status === 'eligible' || j.status === 'review_queue' || j.status === 'applied'
    );

    const orderedJobs = [...eligibleJobs.slice(0, limit)];
    if (priorityJobId !== undefined && !orderedJobs.some((j) => j.id === priorityJobId)) {
      const target = allJobs.find((j) => j.id === priorityJobId);
      if (target) {
        orderedJobs.unshift(target);
      }
    } else if (priorityJobId !== undefined) {
      const idx = orderedJobs.findIndex((j) => j.id === priorityJobId);
      if (idx > 0) {
        const [picked] = orderedJobs.splice(idx, 1);
        orderedJobs.unshift(picked);
      }
    }

    const matchMap = this.matchingEngine.getCachedMatchMap();
    const allVersions = this.db
      .select()
      .from(documentVersionsTable)
      .orderBy(desc(documentVersionsTable.versionNumber))
      .all();

    const versionsByJob = new Map<number, DocumentVersionRecord[]>();
    for (const row of allVersions) {
      const list = versionsByJob.get(row.jobId) ?? [];
      list.push(this.hydrateVersionRow(row));
      versionsByJob.set(row.jobId, list);
    }

    const summaries: DocumentJobSummary[] = [];
    for (const row of orderedJobs) {
      const versions = versionsByJob.get(row.id) ?? [];
      const match = matchMap.get(row.id) ?? null;
      summaries.push({
        job: {
          id: row.id,
          jobHash: row.jobHash,
          canonicalUrl: row.canonicalUrl || row.url,
          title: row.title,
          company: row.company,
          location: row.location ?? 'Unspecified',
          remoteFlag: Boolean(row.remoteFlag),
          remoteType: (row.remoteType as 'remote' | 'hybrid' | 'onsite' | 'unknown') ?? 'unknown',
          description: row.description,
          requirements: JSON.parse(row.requirementsJson || '[]') as string[],
          salary: row.salary,
          salaryMin: row.salaryMin,
          salaryMax: row.salaryMax,
          salaryCurrency: row.salaryCurrency || 'USD',
          postedAt: row.postedAt || row.discoveredAt,
          source: row.source,
          applyUrl: row.applyUrl || row.url,
          applyMethod:
            (row.applyMethod as 'easy_apply' | 'external_form' | 'email' | 'unknown') ?? 'unknown',
          applyEmail: row.applyEmail || '',
          discoveredAt: row.discoveredAt,
          isNew: Boolean(row.isNew),
          status: row.status as
            | 'discovered'
            | 'eligible'
            | 'review_queue'
            | 'skipped'
            | 'closed'
            | 'applied',
          hardFilterPassed: Boolean(row.hardFilterPassed),
          hardFilterReasons: JSON.parse(row.hardFilterReasonsJson || '[]') as string[],
          duplicateOfHash: row.duplicateOfHash,
          lastCheckedAt: row.lastCheckedAt,
          matchScore: row.matchScore,
          matchResult: match,
        },
        versionCount: versions.length,
        latestVersion: versions[0] ?? null,
      });
    }

    return summaries;
  }

  private buildDeterministicTailoredResume(params: {
    jobTitle: string;
    company: string;
    profile: CandidateProfile;
    skills: SkillRecord[];
    projects: ProjectRecord[];
    selectedProjects: SelectedProjectMatch[];
    requirements: ExtractedJobRequirements;
    compactPass?: boolean;
  }): TailoredResumeContent {
    const { jobTitle, profile, skills, projects, selectedProjects, requirements, compactPass } =
      params;

    const orderedSkills = normalizeSkillOrder(skills, projects, requirements);
    const matchedTruthfulSkills = orderedSkills.filter((sk) =>
      [...requirements.mustHaveSkills, ...requirements.niceToHaveSkills, ...requirements.keywords].some(
        (jd) => jd.toLowerCase() === sk.toLowerCase()
      )
    );

    const years = estimateCandidateYears(profile, skills);
    const focusSkills = (
      matchedTruthfulSkills.length > 0 ? matchedTruthfulSkills : orderedSkills
    ).slice(0, 6);

    const baseSummary = profile.summary.trim();
    const roleFocusLine = `${profile.headline || jobTitle}${
      years > 0 ? ` with ${years}+ years of hands-on experience` : ''
    }${focusSkills.length > 0 ? ` specializing in ${focusSkills.join(', ')}` : ''}.`;

    const summary = compactPass
      ? roleFocusLine
      : [roleFocusLine, baseSummary].filter(Boolean).join(' ').slice(0, 480);

    const expLimit = compactPass ? 2 : 3;
    const bulletLimit = compactPass ? 2 : 4;
    const tailoredExperience: TailoredExperienceItem[] = profile.experience
      .slice(0, expLimit)
      .map((exp) => ({
        id: exp.id,
        company: exp.company,
        title: exp.title,
        location: exp.location,
        startDate: exp.startDate,
        endDate: exp.endDate,
        current: exp.current,
        bullets: exp.bullets
          .slice(0, bulletLimit)
          .map((b, idx) => ensureStrongBulletVerb(b, idx))
          .filter(Boolean),
      }));

    const projectById = new Map(projects.map((p) => [p.id, p]));
    const pickedProjects =
      selectedProjects.length > 0
        ? selectedProjects
            .map((sp) => projectById.get(sp.projectId))
            .filter((p): p is ProjectRecord => Boolean(p))
        : projects.slice(0, 3);

    const projCountLimit = compactPass ? 2 : 3;
    const tailoredProjects: TailoredProjectItem[] = pickedProjects
      .slice(0, projCountLimit)
      .map((proj) => {
        const rawBullets: string[] = [];
        if (proj.oneLineSummary) rawBullets.push(proj.oneLineSummary);
        if (proj.solution) rawBullets.push(proj.solution);
        for (const m of proj.metricsImpact) {
          if (m.trim()) rawBullets.push(m.trim());
        }
        const deduped = Array.from(new Set(rawBullets))
          .slice(0, compactPass ? 2 : 3)
          .map((b, idx) => ensureStrongBulletVerb(b, idx));
        return {
          projectId: proj.id,
          title: proj.title,
          role: proj.role,
          startDate: proj.startDate,
          endDate: proj.endDate,
          techStackTags: proj.techStackTags.slice(0, 6),
          githubUrl: proj.githubUrl,
          demoUrl: proj.demoUrl,
          bullets: deduped,
        };
      });

    const links = [
      profile.linkedinUrl,
      profile.githubUrl,
      profile.portfolioUrl,
      ...profile.otherLinks.map((l) => l.url),
    ]
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4);

    return TailoredResumeContentSchema.parse({
      fullName: profile.fullName || 'Candidate',
      email: profile.email || 'candidate@example.com',
      phone: profile.phone,
      location: profile.location,
      headline: profile.headline || jobTitle,
      links,
      summary,
      skills: orderedSkills,
      experience: tailoredExperience,
      projects: tailoredProjects,
      education: profile.education,
      certifications: profile.certifications,
    });
  }

  private buildDeterministicCoverLetter(params: {
    jobTitle: string;
    company: string;
    companyAboutContext: string;
    profile: CandidateProfile;
    skills: SkillRecord[];
    selectedProjects: TailoredProjectItem[];
    requirements: ExtractedJobRequirements;
  }): string {
    const {
      jobTitle,
      company,
      companyAboutContext,
      profile,
      skills,
      selectedProjects,
      requirements,
    } = params;

    const topSkills = skills
      .filter((s) =>
        [...requirements.mustHaveSkills, ...requirements.niceToHaveSkills].some(
          (k) => k.toLowerCase() === s.name.toLowerCase()
        )
      )
      .map((s) => s.name)
      .slice(0, 4);

    const skillPhrase =
      topSkills.length > 0
        ? topSkills.join(', ')
        : skills
            .slice(0, 4)
            .map((s) => s.name)
            .join(', ') || 'full-stack software engineering';

    const aboutSentence = companyAboutContext
      ? `Following ${company}'s work (${companyAboutContext.slice(0, 140).trim().replace(/[.]+$/, '')}), the ${jobTitle} role aligns directly with how I build reliable production systems.`
      : `${company}'s focus on practical engineering for the ${jobTitle} role aligns directly with my background shipping production software.`;

    const p1 = selectedProjects[0];
    const p2 = selectedProjects[1];

    const proj1Para = p1
      ? `In ${p1.title}, I worked as ${p1.role || 'lead engineer'} using ${
          p1.techStackTags.slice(0, 4).join(', ') || skillPhrase
        }. ${p1.bullets.slice(0, 2).join(' ')}`
      : `In my recent engineering work, I focused heavily on ${skillPhrase} to ship maintainable features end-to-end.`;

    const proj2Para = p2
      ? `Similarly, on ${p2.title}, I applied ${
          p2.techStackTags.slice(0, 4).join(', ') || skillPhrase
        } to solve concrete reliability and workflow bottlenecks. ${p2.bullets.slice(0, 2).join(' ')}`
      : profile.experience[0]
        ? `At ${profile.experience[0].company} as ${profile.experience[0].title}, I ${
            profile.experience[0].bullets[0] ||
            `delivered ${skillPhrase} improvements across production workflows`
          }.`
        : `Across my experience building with ${skillPhrase}, I prioritize clean interfaces, verifiable quality, and measurable execution.`;

    const recentRoleSentence = profile.experience[0]
      ? `Most recently at ${profile.experience[0].company}, I worked across ${skillPhrase} to deliver dependable software under real production constraints.`
      : `My core technical foundation spans ${skillPhrase}, grounded in end-to-end delivery from architecture through automated verification.`;

    const closing = `I would welcome a focused technical conversation with the ${company} hiring team about how my experience with ${skillPhrase} and these projects can contribute immediately to the ${jobTitle} roadmap. Thank you for reviewing my application.\n\nSincerely,\n${profile.fullName || 'Candidate'}`;

    let letter = [
      `Dear ${company} Hiring Team,`,
      `${aboutSentence} ${recentRoleSentence}`,
      proj1Para,
      proj2Para,
      closing,
    ].join('\n\n');

    // Keep strictly within 200-300 words
    if (countWords(letter) < 215) {
      const workStyle =
        profile.preferences.remotePreference !== 'any'
          ? `${profile.preferences.remotePreference} collaboration`
          : 'distributed engineering collaboration';
      const filler = `Across day-to-day execution, I combine ${skillPhrase} fundamentals with deterministic automated verification, maintainable system boundaries, and clear technical documentation. My background spans architecture, debugging, and iterative performance tuning tailored to ${company}'s engineering priorities and ${workStyle}.`;
      letter = letter.replace(closing, `${filler}\n\n${closing}`);
    }
    if (countWords(letter) < 210) {
      const extra = `In particular, I value writing testable software with transparent metrics, clean interfaces, and reliable data persistence—practices directly transferable to the ${jobTitle} team at ${company}.`;
      letter = letter.replace(closing, `${extra}\n\n${closing}`);
    }
    if (countWords(letter) < 205) {
      const additionalContext = `Every deliverable I ship is backed by reproducible local tests, structured error handling, and deliberate trade-off documentation so ${company} engineers can iterate with confidence from day one.`;
      letter = letter.replace(closing, `${additionalContext}\n\n${closing}`);
    }
    if (countWords(letter) > 295) {
      const words = letter.split(/\s+/);
      letter = `${words.slice(0, 275).join(' ')}\n\nSincerely,\n${profile.fullName || 'Candidate'}`;
    }

    return letter.trim();
  }

  private async maybeTailorWithLlm(params: {
    llm: LlmProvider;
    baseResume: TailoredResumeContent;
    jobTitle: string;
    company: string;
    jobDescription: string;
    requirements: ExtractedJobRequirements;
    customInstructions: string;
    priorFixes: string[];
    priorViolations: string[];
  }): Promise<TailoredResumeContent> {
    const prompt = [
      `Tailor the candidate's summary, skill priority order, and STAR/impact bullets for "${params.jobTitle}" at ${params.company}.`,
      `STRICT RULES:`,
      `- NEVER invent or add any skill, employer, title, degree, date, or metric/number not present in BASE_RESUME.`,
      `- Integrate exact JD keywords ONLY where they truthfully reflect existing experience/projects.`,
      `- Use strong action verbs in bullets.`,
      params.customInstructions ? `User instructions: ${params.customInstructions}` : '',
      params.priorFixes.length > 0
        ? `ATS fixes to address: ${params.priorFixes.join(' | ')}`
        : '',
      params.priorViolations.length > 0
        ? `CRITICAL: Remove these ungrounded claims flagged previously: ${params.priorViolations.join(' | ')}`
        : '',
      `JD_REQUIREMENTS:\n${JSON.stringify(params.requirements)}`,
      `JD_EXCERPT:\n${params.jobDescription.slice(0, 2200)}`,
      `BASE_RESUME:\n${JSON.stringify(params.baseResume)}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await params.llm.generate(prompt, LlmResumeRewriteSchema, {
      systemInstruction:
        'Return valid JSON matching { summary, skillsOrder, experienceBullets: [{id, bullets}], projectBullets: [{projectId, bullets}] } using only truthful facts from BASE_RESUME.',
      maxRetries: 1,
    });

    if (!res.parsed) return params.baseResume;
    const parsed = LlmResumeRewriteSchema.parse(res.parsed);

    const expMap = new Map(parsed.experienceBullets.map((e) => [e.id, e.bullets]));
    const projMap = new Map(parsed.projectBullets.map((p) => [p.projectId, p.bullets]));

    // Only keep skills from BASE_RESUME allowlist
    const baseSkillMap = new Map(
      params.baseResume.skills.map((s) => [s.toLowerCase(), s])
    );
    const mergedSkills: string[] = [];
    for (const s of parsed.skillsOrder) {
      const canonical = baseSkillMap.get(s.trim().toLowerCase());
      if (canonical && !mergedSkills.includes(canonical)) {
        mergedSkills.push(canonical);
      }
    }
    for (const s of params.baseResume.skills) {
      if (!mergedSkills.includes(s)) mergedSkills.push(s);
    }

    return {
      ...params.baseResume,
      summary: parsed.summary.trim() || params.baseResume.summary,
      skills: mergedSkills,
      experience: params.baseResume.experience.map((exp) => ({
        ...exp,
        bullets:
          (expMap.get(exp.id)?.length ?? 0) > 0
            ? expMap.get(exp.id)!.slice(0, 4)
            : exp.bullets,
      })),
      projects: params.baseResume.projects.map((proj) => ({
        ...proj,
        bullets:
          (projMap.get(proj.projectId)?.length ?? 0) > 0
            ? projMap.get(proj.projectId)!.slice(0, 3)
            : proj.bullets,
      })),
    };
  }

  private async maybeDraftCoverLetterWithLlm(params: {
    llm: LlmProvider;
    fallbackCoverLetter: string;
    jobTitle: string;
    company: string;
    companyAboutContext: string;
    resumeContent: TailoredResumeContent;
  }): Promise<string> {
    const prompt = [
      `Write a 220-280 word cover letter for "${params.jobTitle}" at ${params.company}.`,
      `Structure: opening hook referencing ${params.company}, 2 relevant projects with real metrics from RESUME, closing call to action.`,
      `Rules: NO clichés ("hit the ground running", "fast-paced environment", "team player", "I am writing to express my interest"). NEVER invent metrics or facts not in RESUME.`,
      params.companyAboutContext ? `COMPANY_ABOUT:\n${params.companyAboutContext}` : '',
      `RESUME_FACTS:\n${JSON.stringify({
        name: params.resumeContent.fullName,
        summary: params.resumeContent.summary,
        projects: params.resumeContent.projects,
        experience: params.resumeContent.experience.slice(0, 2),
      })}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await params.llm.generate(prompt, LlmCoverLetterSchema, {
      systemInstruction: 'Return JSON { "coverLetterText": string } between 200 and 300 words.',
      maxRetries: 1,
    });

    if (!res.parsed?.coverLetterText) return params.fallbackCoverLetter;
    const words = countWords(res.parsed.coverLetterText);
    if (words < 150 || words > 350) return params.fallbackCoverLetter;
    return res.parsed.coverLetterText.trim();
  }

  async generateForJob(params: {
    jobId: number;
    templateId?: ResumeTemplateId;
    customInstructions?: string;
    maxIterations?: number;
  }): Promise<DocumentVersionRecord> {
    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, params.jobId)).get();
    if (!job) {
      throw new Error(`Job #${params.jobId} not found`);
    }

    let match = this.matchingEngine.getCachedMatch(params.jobId);
    if (!match) {
      match = await this.matchingEngine.scoreJob(params.jobId);
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const candidateYears = estimateCandidateYears(profile, skills);
    const templateId: ResumeTemplateId = params.templateId ?? 'classic-ats';
    const maxIterations = Math.min(3, Math.max(1, params.maxIterations ?? 3));

    const existingVersions = this.listForJob(params.jobId);
    const nextVersionNumber = (existingVersions[0]?.versionNumber ?? 0) + 1;
    const versionDir = path.join(
      this.documentsRootDir,
      `job-${params.jobId}`,
      `v${nextVersionNumber}`
    );

    const companyAboutContext = await scrapeCompanyAboutContext({
      company: job.company,
      applyUrl: job.applyUrl,
      canonicalUrl: job.canonicalUrl,
      fetchFn: this.fetchFn,
    });

    if (companyAboutContext) {
      this.rateLimiter.recordAudit({
        actionType: 'company_about_scrape',
        target: job.company,
        status: 'succeeded',
        details: { chars: companyAboutContext.length },
      });
    }

    const llm = await this.getActiveLlmIfReady();

    let bestResume = this.buildDeterministicTailoredResume({
      jobTitle: job.title,
      company: job.company,
      profile,
      skills,
      projects,
      selectedProjects: match.selectedProjects,
      requirements: match.extractedRequirements,
      compactPass: false,
    });
    let bestCoverLetter = this.buildDeterministicCoverLetter({
      jobTitle: job.title,
      company: job.company,
      companyAboutContext,
      profile,
      skills,
      selectedProjects: bestResume.projects,
      requirements: match.extractedRequirements,
    });

    let bestHtml = '';
    let bestText = '';
    let bestPdfPath = path.join(versionDir, 'resume.pdf');
    let bestReport: AtsScoreReport | null = null;
    let bestTruth: TruthfulnessCheckResult = { passed: true, violations: [], checkedBy: 'rule-based' };
    let iterationsRun = 0;

    let priorFixes: string[] = [];
    let priorViolations: string[] = [];

    for (let iter = 1; iter <= maxIterations; iter++) {
      iterationsRun = iter;

      let candidateResume = this.buildDeterministicTailoredResume({
        jobTitle: job.title,
        company: job.company,
        profile,
        skills,
        projects,
        selectedProjects: match.selectedProjects,
        requirements: match.extractedRequirements,
        compactPass: priorFixes.some((f) => f.toLowerCase().includes('condense')) || iter >= 3,
      });

      if (llm) {
        try {
          candidateResume = await this.maybeTailorWithLlm({
            llm,
            baseResume: candidateResume,
            jobTitle: job.title,
            company: job.company,
            jobDescription: job.description,
            requirements: match.extractedRequirements,
            customInstructions: params.customInstructions ?? '',
            priorFixes,
            priorViolations,
          });
        } catch {
          // Deterministic resume remains fallback
        }
      }

      let candidateCoverLetter = this.buildDeterministicCoverLetter({
        jobTitle: job.title,
        company: job.company,
        companyAboutContext,
        profile,
        skills,
        selectedProjects: candidateResume.projects,
        requirements: match.extractedRequirements,
      });

      if (llm && iter === 1) {
        try {
          candidateCoverLetter = await this.maybeDraftCoverLetterWithLlm({
            llm,
            fallbackCoverLetter: candidateCoverLetter,
            jobTitle: job.title,
            company: job.company,
            companyAboutContext,
            resumeContent: candidateResume,
          });
        } catch {
          // Keep deterministic cover letter
        }
      }

      // Truthfulness Guard (Rule-based + optional 2nd LLM pass)
      const truthResult = await verifyTruthfulness({
        resume: candidateResume,
        coverLetterText: candidateCoverLetter,
        profile,
        skills,
        projects,
        llmProvider: llm,
      });

      if (!truthResult.passed) {
        priorViolations = truthResult.violations.map((v) => `${v.category}: ${v.claim}`);
        this.logger?.warn('documents', `Truthfulness guard blocked iteration ${iter} for job #${params.jobId}`, {
          violations: priorViolations,
        });

        // Fall back to strict grounded deterministic output if final iteration failed LLM check
        if (iter === maxIterations) {
          candidateResume = this.buildDeterministicTailoredResume({
            jobTitle: job.title,
            company: job.company,
            profile,
            skills,
            projects,
            selectedProjects: match.selectedProjects,
            requirements: match.extractedRequirements,
            compactPass: false,
          });
          candidateCoverLetter = this.buildDeterministicCoverLetter({
            jobTitle: job.title,
            company: job.company,
            companyAboutContext,
            profile,
            skills,
            selectedProjects: candidateResume.projects,
            requirements: match.extractedRequirements,
          });
          const fallbackTruth = runRuleBasedTruthfulnessCheck({
            resume: candidateResume,
            coverLetterText: candidateCoverLetter,
            profile,
            skills,
            projects,
          });
          bestTruth = fallbackTruth;
        } else {
          continue;
        }
      } else {
        bestTruth = truthResult;
      }

      const candidateHtml = renderResumeHtml(candidateResume, templateId);
      const pdfResult = await renderAndVerifyPdf({
        html: candidateHtml,
        outputPath: path.join(versionDir, 'resume.pdf'),
        renderPdfFn: this.renderPdfFn,
        logger: this.logger,
      });

      const plainFallback = renderResumePlainText(candidateResume);
      const extractedText =
        pdfResult.extractedText.length >= 40 ? pdfResult.extractedText : plainFallback;

      const atsReport = scoreResumeForAts({
        resumeContent: candidateResume,
        extractedPdfText: extractedText,
        pageCount: pdfResult.pageCount,
        candidateYears,
        requirements: match.extractedRequirements,
      });

      if (!bestReport || atsReport.score >= bestReport.score) {
        bestResume = candidateResume;
        bestCoverLetter = candidateCoverLetter;
        bestHtml = candidateHtml;
        bestText = extractedText;
        bestPdfPath = pdfResult.pdfPath;
        bestReport = atsReport;
      }

      if (atsReport.score >= 85 && bestTruth.passed) {
        break;
      }

      priorFixes = atsReport.fixes;
    }

    // Ensure final rendered outputs exist if all iterations were blocked early
    if (!bestReport) {
      bestHtml = renderResumeHtml(bestResume, templateId);
      const pdfResult = await renderAndVerifyPdf({
        html: bestHtml,
        outputPath: path.join(versionDir, 'resume.pdf'),
        renderPdfFn: this.renderPdfFn,
        logger: this.logger,
      });
      bestText = pdfResult.extractedText || renderResumePlainText(bestResume);
      bestPdfPath = pdfResult.pdfPath;
      bestReport = scoreResumeForAts({
        resumeContent: bestResume,
        extractedPdfText: bestText,
        pageCount: pdfResult.pageCount,
        candidateYears,
        requirements: match.extractedRequirements,
      });
    }

    // Render Cover Letter HTML + PDF
    const coverLetterHtml = renderCoverLetterHtml({
      candidateName: bestResume.fullName,
      candidateEmail: bestResume.email,
      candidatePhone: bestResume.phone,
      candidateLocation: bestResume.location,
      company: job.company,
      roleTitle: job.title,
      coverLetterText: bestCoverLetter,
    });
    const coverPdfResult = await renderAndVerifyPdf({
      html: coverLetterHtml,
      outputPath: path.join(versionDir, 'cover-letter.pdf'),
      renderPdfFn: this.renderPdfFn,
      logger: this.logger,
    });

    const now = new Date().toISOString();
    const autoApproved = bestReport.score >= 85 && bestTruth.passed;

    if (autoApproved) {
      this.db
        .update(documentVersionsTable)
        .set({ approved: 0 })
        .where(eq(documentVersionsTable.jobId, params.jobId))
        .run();
    }

    const inserted = this.db
      .insert(documentVersionsTable)
      .values({
        jobId: params.jobId,
        versionNumber: nextVersionNumber,
        templateId,
        resumeJson: JSON.stringify(bestResume),
        resumeHtml: bestHtml,
        resumeText: bestText,
        resumePdfPath: bestPdfPath,
        coverLetterText: bestCoverLetter,
        coverLetterHtml,
        coverLetterPdfPath: coverPdfResult.pdfPath,
        companyAboutContext,
        atsScore: bestReport.score,
        atsReportJson: JSON.stringify(bestReport),
        truthfulnessJson: JSON.stringify(bestTruth),
        iterationsRun,
        approved: autoApproved ? 1 : 0,
        editedManually: 0,
        createdAt: now,
      })
      .returning()
      .get();

    this.upsertApplicationRecord(params.jobId, bestPdfPath, bestCoverLetter, autoApproved, now);

    this.rateLimiter.recordAudit({
      actionType: 'document_generate',
      target: `job:${params.jobId}:v${nextVersionNumber}`,
      status: 'succeeded',
      details: {
        templateId,
        atsScore: bestReport.score,
        truthPassed: bestTruth.passed,
        iterationsRun,
        pageCount: bestReport.pageCount,
      },
    });

    this.logger?.info('documents', `Generated v${nextVersionNumber} tailored documents for job #${params.jobId}`, {
      templateId,
      atsScore: bestReport.score,
      iterationsRun,
      truthPassed: bestTruth.passed,
    });

    return this.hydrateVersionRow(inserted);
  }

  async saveManualEdit(params: {
    jobId: number;
    templateId?: ResumeTemplateId;
    resumeContent: TailoredResumeContent;
    coverLetterText: string;
  }): Promise<DocumentVersionRecord> {
    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, params.jobId)).get();
    if (!job) throw new Error(`Job #${params.jobId} not found`);

    let match = this.matchingEngine.getCachedMatch(params.jobId);
    if (!match) {
      match = await this.matchingEngine.scoreJob(params.jobId);
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const candidateYears = estimateCandidateYears(profile, skills);
    const templateId: ResumeTemplateId = params.templateId ?? 'classic-ats';

    const existing = this.listForJob(params.jobId);
    const nextVersion = (existing[0]?.versionNumber ?? 0) + 1;
    const versionDir = path.join(this.documentsRootDir, `job-${params.jobId}`, `v${nextVersion}`);

    const truth = runRuleBasedTruthfulnessCheck({
      resume: params.resumeContent,
      coverLetterText: params.coverLetterText,
      profile,
      skills,
      projects,
    });

    const resumeHtml = renderResumeHtml(params.resumeContent, templateId);
    const resumePdf = await renderAndVerifyPdf({
      html: resumeHtml,
      outputPath: path.join(versionDir, 'resume.pdf'),
      renderPdfFn: this.renderPdfFn,
      logger: this.logger,
    });
    const resumeText =
      resumePdf.extractedText.length >= 40
        ? resumePdf.extractedText
        : renderResumePlainText(params.resumeContent);

    const atsReport = scoreResumeForAts({
      resumeContent: params.resumeContent,
      extractedPdfText: resumeText,
      pageCount: resumePdf.pageCount,
      candidateYears,
      requirements: match.extractedRequirements,
    });

    const coverLetterHtml = renderCoverLetterHtml({
      candidateName: params.resumeContent.fullName,
      candidateEmail: params.resumeContent.email,
      candidatePhone: params.resumeContent.phone,
      candidateLocation: params.resumeContent.location,
      company: job.company,
      roleTitle: job.title,
      coverLetterText: params.coverLetterText,
    });
    const coverPdf = await renderAndVerifyPdf({
      html: coverLetterHtml,
      outputPath: path.join(versionDir, 'cover-letter.pdf'),
      renderPdfFn: this.renderPdfFn,
      logger: this.logger,
    });

    const now = new Date().toISOString();
    const inserted = this.db
      .insert(documentVersionsTable)
      .values({
        jobId: params.jobId,
        versionNumber: nextVersion,
        templateId,
        resumeJson: JSON.stringify(params.resumeContent),
        resumeHtml,
        resumeText,
        resumePdfPath: resumePdf.pdfPath,
        coverLetterText: params.coverLetterText,
        coverLetterHtml,
        coverLetterPdfPath: coverPdf.pdfPath,
        companyAboutContext: existing[0]?.companyAboutContext ?? '',
        atsScore: atsReport.score,
        atsReportJson: JSON.stringify(atsReport),
        truthfulnessJson: JSON.stringify(truth),
        iterationsRun: 1,
        approved: 0,
        editedManually: 1,
        createdAt: now,
      })
      .returning()
      .get();

    this.rateLimiter.recordAudit({
      actionType: 'document_generate',
      target: `job:${params.jobId}:v${nextVersion}:manual`,
      status: 'succeeded',
      details: { atsScore: atsReport.score, truthPassed: truth.passed },
    });

    return this.hydrateVersionRow(inserted);
  }

  approveVersion(versionId: number): DocumentVersionRecord {
    const row = this.db
      .select()
      .from(documentVersionsTable)
      .where(eq(documentVersionsTable.id, versionId))
      .get();
    if (!row) throw new Error(`Document version #${versionId} not found`);

    this.db
      .update(documentVersionsTable)
      .set({ approved: 0 })
      .where(eq(documentVersionsTable.jobId, row.jobId))
      .run();

    const updated = this.db
      .update(documentVersionsTable)
      .set({ approved: 1 })
      .where(eq(documentVersionsTable.id, versionId))
      .returning()
      .get();

    this.upsertApplicationRecord(
      row.jobId,
      row.resumePdfPath,
      row.coverLetterText,
      true,
      new Date().toISOString()
    );

    return this.hydrateVersionRow(updated);
  }

  getPdfBase64(versionId: number, docType: 'resume' | 'cover_letter'): {
    fileName: string;
    mimeType: string;
    base64: string;
  } {
    const row = this.db
      .select()
      .from(documentVersionsTable)
      .where(eq(documentVersionsTable.id, versionId))
      .get();
    if (!row) throw new Error(`Document version #${versionId} not found`);

    const filePath = docType === 'resume' ? row.resumePdfPath : row.coverLetterPdfPath;
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error(`PDF file not found on disk for version #${versionId}`);
    }

    const buf = fs.readFileSync(filePath);
    return {
      fileName: `job-${row.jobId}-v${row.versionNumber}-${docType}.pdf`,
      mimeType: 'application/pdf',
      base64: buf.toString('base64'),
    };
  }

  renderPreviewHtml(versionId: number, templateId?: ResumeTemplateId): {
    resumeHtml: string;
    coverLetterHtml: string;
  } {
    const row = this.db
      .select()
      .from(documentVersionsTable)
      .where(eq(documentVersionsTable.id, versionId))
      .get();
    if (!row) throw new Error(`Document version #${versionId} not found`);

    const resumeContent = JSON.parse(row.resumeJson) as TailoredResumeContent;
    const effectiveTemplate = templateId ?? (row.templateId as ResumeTemplateId);
    return {
      resumeHtml: renderResumeHtml(resumeContent, effectiveTemplate),
      coverLetterHtml: row.coverLetterHtml,
    };
  }

  private upsertApplicationRecord(
    jobId: number,
    resumePdfPath: string,
    coverLetterText: string,
    approved: boolean,
    now: string
  ): void {
    const existing = this.db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.jobId, jobId))
      .get();

    if (existing) {
      this.db
        .update(applicationsTable)
        .set({
          status: existing.status === 'submitted' ? existing.status : approved ? 'ready_for_review' : 'tailoring',
          tailoredResumePath: resumePdfPath,
          tailoredCoverLetter: coverLetterText,
          updatedAt: now,
        })
        .where(eq(applicationsTable.id, existing.id))
        .run();
    } else {
      this.db
        .insert(applicationsTable)
        .values({
          jobId,
          status: approved ? 'ready_for_review' : 'tailoring',
          tailoredResumePath: resumePdfPath,
          tailoredCoverLetter: coverLetterText,
          updatedAt: now,
        })
        .run();
    }
  }
}
