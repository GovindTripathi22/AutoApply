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
import {
  cleanEducationItem,
  cleanProjectTitle,
  formatCandidateDisplayName,
  isLikelyTechStackLine,
} from '../vault/resumeParser';
import { detectCandidateLevel, estimateCandidateYears } from '../discovery/hardFilter';
import { resolveReadyLlmProvider, type LlmProvider } from '../llm';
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
  'Engineered',
  'Architected',
  'Built',
  'Developed',
  'Implemented',
  'Designed',
  'Delivered',
  'Optimized',
  'Automated',
  'Shipped',
  'Spearheaded',
  'Streamlined',
];

const ALREADY_ACTION_LED_RE =
  /^(?:Shipped|Built|Designed|Implemented|Trained|Engineered|Architected|Developed|Created|Deployed|Integrated|Optimized|Automated|Launched|Led|Crafted|Established|Reduced|Improved|Scaled|Constructed|Maintained|Migrated|Delivered|Drove|Streamlined|Spearheaded|Orchestrated|Refactored|Published|Authored|Formulated|Modeled|Evaluated|Resolved|Accelerated|Pioneered|Enhanced|Executed|Validated)\b/;

const WEAK_OPENER_REPLACEMENTS: Array<{ re: RegExp; replacement: string }> = [
  { re: /^worked\s+on\s+(?:building|creating|developing)\s+/i, replacement: 'Engineered ' },
  { re: /^worked\s+on\s+/i, replacement: 'Engineered ' },
  { re: /^responsible\s+for\s+(?:building|developing|creating)\s+/i, replacement: 'Architected ' },
  { re: /^responsible\s+for\s+(?:managing|leading)\s+/i, replacement: 'Led ' },
  { re: /^responsible\s+for\s+/i, replacement: 'Owned and delivered ' },
  { re: /^helped\s+(?:with|to|in)\s+(?:building|developing|creating)\s+/i, replacement: 'Collaborated to build ' },
  { re: /^helped\s+(?:with|to|in)\s+/i, replacement: 'Contributed to ' },
  { re: /^assisted\s+(?:in|with)\s+/i, replacement: 'Supported and delivered ' },
  { re: /^participated\s+in\s+/i, replacement: 'Contributed to ' },
  { re: /^tasked\s+with\s+/i, replacement: 'Executed ' },
  { re: /^involved\s+in\s+/i, replacement: 'Engineered ' },
  { re: /^used\s+([A-Za-z0-9.+#/-]+(?:\s+and\s+[A-Za-z0-9.+#/-]+)?)\s+to\s+([a-z]+)/i, replacement: 'Leveraged $1 to $2' },
  { re: /^made\s+(?:a|an|the)\s+/i, replacement: 'Built ' },
  { re: /^created\s+(?:a|an)\s+/i, replacement: 'Engineered ' },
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

function polishBulletProse(raw: string): string {
  let s = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-•*▪‣]+\s*/, '')
    .replace(/\s+([,.;:!?])/g, '$1');

  if (!s) return '';

  // Tighten verbose filler phrases without altering any factual claim or metric
  s = s
    .replace(/\bin order to\b/gi, 'to')
    .replace(/\bwas able to\s+/gi, '')
    .replace(/\bsuccessfully\s+/gi, '')
    .replace(/\bthat allows users to\b/gi, 'enabling users to')
    .replace(/\bwhich allows users to\b/gi, 'enabling users to')
    .replace(/\bwith the help of\b/gi, 'using')
    .replace(/\butilizing\b/gi, 'using')
    .replace(/\bmake use of\b/gi, 'use')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Upgrade weak passive openers into strong engineering action verbs
  for (const rule of WEAK_OPENER_REPLACEMENTS) {
    if (rule.re.test(s)) {
      s = s.replace(rule.re, rule.replacement);
      break;
    }
  }

  return s.charAt(0).toUpperCase() + s.slice(1);
}

function ensureStrongBulletVerb(
  bullet: string,
  index: number,
  usedVerbs?: Set<string>
): string {
  const polished = polishBulletProse(bullet);
  if (!polished) return '';
  const withPeriod = /[.!?]$/.test(polished) ? polished : `${polished}.`;

  const firstWordMatch = withPeriod.match(/^([A-Za-z]+)/);
  const firstWord = firstWordMatch?.[1] ?? '';
  const firstLower = firstWord.toLowerCase();

  if (ALREADY_ACTION_LED_RE.test(withPeriod) || /^[A-Z][a-z]+ed\b/.test(withPeriod)) {
    // Avoid repeating the exact same opener twice in the same experience/project block
    if (usedVerbs && usedVerbs.has(firstLower)) {
      const altVerb =
        STRONG_ACTION_VERBS.find((v) => !usedVerbs.has(v.toLowerCase())) ??
        STRONG_ACTION_VERBS[index % STRONG_ACTION_VERBS.length];
      if (['built', 'created', 'made', 'developed', 'implemented', 'designed', 'engineered'].includes(firstLower)) {
        usedVerbs.add(altVerb.toLowerCase());
        return withPeriod.replace(/^[A-Za-z]+/, altVerb);
      }
    }
    usedVerbs?.add(firstLower);
    return withPeriod;
  }

  const verb =
    (usedVerbs
      ? STRONG_ACTION_VERBS.find((v) => !usedVerbs.has(v.toLowerCase()))
      : undefined) ?? STRONG_ACTION_VERBS[index % STRONG_ACTION_VERBS.length];
  usedVerbs?.add(verb.toLowerCase());

  const loweredFirst =
    /^[A-Z]{2,}\b/.test(withPeriod) ||
    /^(?:Next\.js|Node\.js|TypeScript|JavaScript|Python|React|SQL|API|LLM|RAG|MCP|FAISS|Scikit-Learn|Firebase|PostgreSQL|Docker|Kubernetes|GraphQL)/.test(
      withPeriod
    )
      ? withPeriod
      : withPeriod.charAt(0).toLowerCase() + withPeriod.slice(1);
  return `${verb} ${loweredFirst}`;
}

function scoreBulletJdRelevance(bullet: string, requirements: ExtractedJobRequirements): number {
  const lower = bullet.toLowerCase();
  let score = 0;
  for (const kw of requirements.mustHaveSkills) {
    if (kw.length >= 2 && lower.includes(kw.toLowerCase())) score += 3;
  }
  for (const kw of requirements.niceToHaveSkills) {
    if (kw.length >= 2 && lower.includes(kw.toLowerCase())) score += 1.5;
  }
  for (const kw of requirements.keywords.slice(0, 12)) {
    if (kw.length >= 3 && lower.includes(kw.toLowerCase())) score += 1;
  }
  return score;
}

function truncateAtSentenceBoundary(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const ensured = /[.!?]$/.test(clean) ? clean : `${clean}.`;
  if (ensured.length <= maxChars) return ensured;

  const sentences = ensured.match(/[^.!?]+[.!?]+/g) ?? [ensured];
  let out = '';
  for (const sentence of sentences) {
    const candidate = out ? `${out} ${sentence.trim()}` : sentence.trim();
    if (candidate.length <= maxChars) {
      out = candidate;
    } else {
      break;
    }
  }
  if (out.length >= 60) return out;
  // Clean word-boundary fallback if a single sentence is longer than maxChars
  const slice = ensured.slice(0, maxChars).replace(/\s+\S*$/, '').replace(/[,;:\s]+$/, '');
  return /[.!?]$/.test(slice) ? slice : `${slice}.`;
}

function normalizeForDedup(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function deduplicateBullets(candidates: string[]): string[] {
  // Keep longer, more complete bullets when one is a prefix/substring of another
  const cleaned = candidates
    .map((b) => b.replace(/\s+/g, ' ').trim().replace(/^[-•*]\s*/, ''))
    .filter((b) => b.length >= 16 && !isLikelyTechStackLine(b));

  const kept: string[] = [];
  for (const item of cleaned) {
    const normItem = normalizeForDedup(item);
    if (!normItem) continue;

    let replacedOrDuplicate = false;
    for (let i = 0; i < kept.length; i++) {
      const normKept = normalizeForDedup(kept[i]);
      if (normKept === normItem || normKept.includes(normItem)) {
        replacedOrDuplicate = true;
        break;
      }
      if (normItem.includes(normKept)) {
        // Incoming bullet is a fuller version of the kept truncated bullet
        kept[i] = item;
        replacedOrDuplicate = true;
        break;
      }
      // Check high token overlap (>75%) to prevent near-duplicate bullets
      const tokensA = new Set(normItem.split(' ').filter((w) => w.length > 2));
      const tokensB = new Set(normKept.split(' ').filter((w) => w.length > 2));
      if (tokensA.size >= 5 && tokensB.size >= 5) {
        let overlap = 0;
        for (const t of tokensA) if (tokensB.has(t)) overlap++;
        const ratio = overlap / Math.min(tokensA.size, tokensB.size);
        if (ratio >= 0.78) {
          if (item.length > kept[i].length) kept[i] = item;
          replacedOrDuplicate = true;
          break;
        }
      }
    }
    if (!replacedOrDuplicate) {
      kept.push(item);
    }
  }
  return kept;
}

function extractCleanProjectBullets(
  proj: ProjectRecord,
  maxBullets: number,
  requirements?: ExtractedJobRequirements
): string[] {
  const rawLines: string[] = [];

  const pushLines = (block: string) => {
    if (!block) return;
    for (const part of block.split(/\r?\n/)) {
      const s = part.trim();
      if (!s || isLikelyTechStackLine(s)) continue;
      // Split accidental "TechStackShipped..." concatenation if still present
      const cleaned = s
        .replace(
          /^.*?(?:Tailwind CSS|Web Speech API|AI Agents|Multi-Agent|Vite)\s*(?=(?:Shipped|Built|Designed|Implemented|Trained|Engineered)\b)/i,
          ''
        )
        .trim();
      if (cleaned && !isLikelyTechStackLine(cleaned)) {
        rawLines.push(cleaned);
      }
    }
  };

  // Prefer complete detailedDescription lines first, then solution, metricsImpact, oneLineSummary
  pushLines(proj.detailedDescription);
  pushLines(proj.solution);
  for (const m of proj.metricsImpact) pushLines(m);
  pushLines(proj.oneLineSummary);

  const deduped = deduplicateBullets(rawLines);
  // Rank bullets by quantification + JD relevance while preserving narrative order for ties
  const scored = deduped.map((b, idx) => ({
    bullet: b,
    idx,
    score:
      scoreBulletQuantification(b) * 2 +
      (requirements ? scoreBulletJdRelevance(b, requirements) : 0),
  }));
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  const usedVerbs = new Set<string>();
  return scored
    .slice(0, maxBullets)
    .map((item, idx) => ensureStrongBulletVerb(item.bullet, idx, usedVerbs))
    .filter(Boolean);
}

function buildTailoredHeadline(
  profile: CandidateProfile,
  orderedSkills: string[],
  isFresherOrEntry: boolean
): string {
  const raw = (profile.headline ?? '').trim();
  const isRedundantDefault =
    !raw ||
    /^software engineer intern\s*[·|/-]\s*software engineer$/i.test(raw) ||
    /github\.com|linkedin\.com/i.test(raw);

  if (!isRedundantDefault && raw.length <= 85) {
    return raw;
  }

  const corpus = `${profile.summary} ${orderedSkills.join(' ')}`.toLowerCase();
  const hasFullStack = /\b(full[-\s]?stack|next\.?js|react|typescript|node\.?js)\b/i.test(corpus);
  const hasAi = /\b(generative\s+ai|gen\s*ai|llm|rag|agentic|multi-agent|mcp|machine\s+learning|scikit-learn|pytorch)\b/i.test(
    corpus
  );

  if (hasFullStack && hasAi) {
    return isFresherOrEntry
      ? 'Full-Stack & Generative AI Software Engineer'
      : 'Full-Stack & AI Systems Engineer';
  }
  if (hasAi) return 'AI & Software Engineer';
  if (hasFullStack) return 'Full-Stack Software Engineer';
  return isFresherOrEntry ? 'Software Engineer · Computer Science' : 'Software Engineer';
}

function scoreBulletQuantification(bullet: string): number {
  let score = 0;
  if (/\d+(?:\.\d+)?%/.test(bullet)) score += 3;
  if (/\b\d+(?:[.,]\d+)?(?:\+|x|k|m|ms|s|hrs?|users?|students?|requests?|routes?|tools?|stages?|tiers?|sources?)\b/i.test(bullet)) score += 2;
  if (/\d/.test(bullet)) score += 1;
  return score;
}

function extractUniversalVerifiedKeywords(params: {
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  missingKeywords: string[];
}): string[] {
  const { profile, skills, projects, missingKeywords } = params;
  if (missingKeywords.length === 0) return [];

  // Build candidate's full Universal Resume verified text corpus (zero fabrication)
  const corpus = [
    profile.headline,
    profile.summary,
    ...skills.map((s) => `${s.name} ${s.category}`),
    ...profile.experience.flatMap((e) => [e.title, e.company, ...e.bullets]),
    ...projects.flatMap((p) => [
      p.title,
      p.role,
      p.oneLineSummary,
      p.detailedDescription,
      p.problem,
      p.solution,
      ...p.techStackTags,
      ...p.metricsImpact,
    ]),
    ...profile.education.map((ed) => `${ed.degree} ${ed.field} ${ed.school} ${ed.coursework ?? ''}`),
    ...profile.certifications.map((c) => `${c.name} ${c.issuer}`),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const verified: string[] = [];
  for (const kw of missingKeywords) {
    const clean = kw.trim();
    if (!clean || clean.length < 2) continue;
    const lower = clean.toLowerCase();
    // Strict zero-fabrication: only surface keywords literally present in candidate's Universal Resume corpus
    if (corpus.includes(lower)) {
      verified.push(clean);
    }
  }
  return Array.from(new Set(verified)).slice(0, 8);
}

function normalizeSkillOrder(
  candidateSkills: SkillRecord[],
  projects: ProjectRecord[],
  reqs: ExtractedJobRequirements,
  extraVerifiedTerms: string[] = []
): string[] {
  const allCandidate = new Map<string, string>();
  const addSkill = (raw: string) => {
    const display = raw.trim().replace(/[.;]+$/, '');
    if (!display || display.length < 2 || display.length > 34) return;
    const k = display.toLowerCase();
    // Avoid noisy duplicate aliases & redundant versioned siblings (e.g., React + React 18, Next.js + Next.js 15)
    if (k === 'tailwind' && allCandidate.has('tailwind css')) return;
    if (k === 'tailwind css' && allCandidate.has('tailwind')) {
      allCandidate.delete('tailwind');
    }
    if (k === 'rest api' && allCandidate.has('rest apis')) return;
    if (k === 'python microservices' && allCandidate.has('python')) {
      if (!allCandidate.has('microservices')) allCandidate.set('microservices', 'Microservices');
      return;
    }
    if (k === 'python' && allCandidate.has('python microservices')) {
      allCandidate.delete('python microservices');
      if (!allCandidate.has('microservices')) allCandidate.set('microservices', 'Microservices');
    }
    if (/^react\s+\d+$/i.test(k) && allCandidate.has('react')) return;
    if (/^next\.?js\s+\d+$/i.test(k) && allCandidate.has('next.js')) return;
    if (k === 'react') {
      for (const existing of Array.from(allCandidate.keys())) {
        if (/^react\s+\d+$/i.test(existing)) allCandidate.delete(existing);
      }
    }
    if (k === 'next.js') {
      for (const existing of Array.from(allCandidate.keys())) {
        if (/^next\.?js\s+\d+$/i.test(existing)) allCandidate.delete(existing);
      }
    }
    if (!allCandidate.has(k)) allCandidate.set(k, display);
  };

  for (const s of candidateSkills) addSkill(s.name);
  for (const p of projects) {
    for (const tag of p.techStackTags) addSkill(tag);
  }
  for (const term of extraVerifiedTerms) addSkill(term);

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

  return ordered.slice(0, 26);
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
    return resolveReadyLlmProvider(this.settingsStore, {
      logger: this.logger,
      fetchFn: this.fetchFn,
    });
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
    missingKeywords?: string[];
    passNumber?: number;
  }): TailoredResumeContent {
    const {
      jobTitle,
      profile,
      skills,
      projects,
      selectedProjects,
      requirements,
      compactPass,
      missingKeywords = [],
      passNumber = 1,
    } = params;

    // On Pass 2 & Pass 3, surface additional JD keywords ONLY when truthfully backed by the candidate's Universal Resume
    const verifiedMissingTerms =
      passNumber >= 2
        ? extractUniversalVerifiedKeywords({
            profile,
            skills,
            projects,
            missingKeywords,
          })
        : [];

    const orderedSkills = normalizeSkillOrder(skills, projects, requirements, verifiedMissingTerms);
    const jdTargetTerms = [
      ...requirements.mustHaveSkills,
      ...requirements.niceToHaveSkills,
      ...requirements.keywords,
    ];
    const matchedTruthfulSkills = orderedSkills.filter((sk) =>
      jdTargetTerms.some(
        (jd) =>
          jd.toLowerCase() === sk.toLowerCase() ||
          sk.toLowerCase().includes(jd.toLowerCase()) ||
          jd.toLowerCase().includes(sk.toLowerCase())
      )
    );

    const level = detectCandidateLevel(profile, skills);
    const headline = buildTailoredHeadline(profile, orderedSkills, level.isFresherOrEntry);
    const focusSkills = (
      matchedTruthfulSkills.length > 0 ? matchedTruthfulSkills : orderedSkills
    ).slice(0, passNumber >= 2 ? 7 : 5);

    // Craft a sharp, recruiter-grade 2-3 sentence summary tailored to the target role (zero fabrication)
    const baseSummary = profile.summary.replace(/\s+/g, ' ').trim();
    const missingFromBase = focusSkills.filter(
      (sk) => !baseSummary.toLowerCase().includes(sk.toLowerCase())
    );
    const verifiedAddonTerms = Array.from(
      new Set([...(passNumber >= 2 ? verifiedMissingTerms : []), ...missingFromBase])
    ).slice(0, 5);

    let summary = '';
    if (baseSummary.length >= 60) {
      const tailoredTail =
        verifiedAddonTerms.length >= 2
          ? ` Hands-on expertise across ${verifiedAddonTerms.join(', ')} aligned with ${jobTitle} engineering workflows.`
          : verifiedAddonTerms.length === 1
            ? ` Experienced with ${verifiedAddonTerms[0]} in production software delivery.`
            : '';
      summary = truncateAtSentenceBoundary(
        `${baseSummary}${tailoredTail}`,
        compactPass ? 340 : 460
      );
    } else {
      const yearsPhrase =
        !level.isFresherOrEntry && level.candidateYears >= 2
          ? ` with ${level.candidateYears}+ years of production engineering experience`
          : level.graduationYear
            ? ` (Class of ${level.graduationYear})`
            : '';
      const topProjectRef = projects[0] ? ` Proven delivery on systems including ${cleanProjectTitle(projects[0].title)}.` : '';
      const rawFallback = `${headline}${yearsPhrase} focused on shipping reliable, scalable software${
        focusSkills.length > 0 ? ` using ${focusSkills.slice(0, 6).join(', ')}` : ''
      }.${topProjectRef}`;
      summary = truncateAtSentenceBoundary(rawFallback, compactPass ? 320 : 440);
    }

    const expLimit = compactPass ? 2 : 3;
    const bulletLimit = compactPass ? 2 : 4;
    const tailoredExperience: TailoredExperienceItem[] = profile.experience
      .slice(0, expLimit)
      .map((exp) => {
        const cleanBullets = deduplicateBullets(exp.bullets);
        const prioritizedBullets = [...cleanBullets].sort((a, b) => {
          const scoreA = scoreBulletQuantification(a) * 2 + scoreBulletJdRelevance(a, requirements);
          const scoreB = scoreBulletQuantification(b) * 2 + scoreBulletJdRelevance(b, requirements);
          return scoreB - scoreA;
        });
        const usedVerbs = new Set<string>();
        return {
          id: exp.id,
          company: exp.company,
          title: exp.title,
          location: exp.location,
          startDate: exp.startDate,
          endDate: exp.endDate,
          current: exp.current,
          bullets: prioritizedBullets
            .slice(0, bulletLimit)
            .map((b, idx) => ensureStrongBulletVerb(b, idx, usedVerbs))
            .filter(Boolean),
        };
      });

    // Order projects: JD-selected projects first, then remaining strong projects so freshers have a rich 1-page portfolio
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const orderedProjects: ProjectRecord[] = [];
    const seenProjIds = new Set<number>();
    for (const sp of selectedProjects) {
      const found = projectById.get(sp.projectId);
      if (found && !seenProjIds.has(found.id)) {
        seenProjIds.add(found.id);
        orderedProjects.push(found);
      }
    }
    for (const p of projects) {
      if (!seenProjIds.has(p.id)) {
        seenProjIds.add(p.id);
        orderedProjects.push(p);
      }
    }

    const hasExperience = tailoredExperience.length > 0;
    const projCountLimit = compactPass ? (hasExperience ? 2 : 4) : hasExperience ? 3 : 5;
    const projBulletLimit = compactPass ? 2 : hasExperience ? 2 : 3;

    const tailoredProjects: TailoredProjectItem[] = orderedProjects
      .slice(0, projCountLimit)
      .map((proj) => {
        const cleanRole =
          proj.role && !/^developer$/i.test(proj.role.trim()) ? proj.role.trim() : '';
        const rawCleanTags = proj.techStackTags
          .map((t) => t.trim())
          .filter((t) => t && !/^github$/i.test(t) && !/^tailwind$/i.test(t));
        const cleanTags = rawCleanTags
          .filter((tag, idx, arr) => {
            const lower = tag.toLowerCase();
            if (arr.findIndex((other) => other.toLowerCase() === lower) !== idx) return false;
            // Drop redundant short tag when a more specific compound tag already covers it (e.g. "Python" + "Python Microservices", "LLM" + "LLM Structured Outputs")
            const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const wordRe = new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`, 'i');
            if (
              !tag.includes(' ') &&
              arr.some((other) => other.toLowerCase() !== lower && other.includes(' ') && wordRe.test(other))
            ) {
              return false;
            }
            return true;
          })
          .slice(0, 6);
        return {
          projectId: proj.id,
          title: cleanProjectTitle(proj.title),
          role: cleanRole,
          startDate: proj.startDate,
          endDate: proj.endDate,
          techStackTags: cleanTags,
          githubUrl: proj.githubUrl,
          demoUrl: proj.demoUrl,
          bullets: extractCleanProjectBullets(proj, projBulletLimit, requirements),
        };
      })
      .filter((p) => p.title.length >= 2 && p.bullets.length > 0);

    const links = [
      profile.linkedinUrl,
      profile.githubUrl,
      profile.portfolioUrl,
      ...profile.otherLinks.map((l) => l.url),
    ]
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4);

    const cleanEducation = profile.education.map((ed) =>
      cleanEducationItem(ed, `${profile.summary} ${profile.headline}`)
    );

    return TailoredResumeContentSchema.parse({
      fullName: formatCandidateDisplayName(profile.fullName) || 'Candidate',
      email: profile.email || 'candidate@example.com',
      phone: profile.phone,
      location: profile.location,
      headline,
      links,
      summary,
      skills: orderedSkills,
      experience: tailoredExperience,
      projects: tailoredProjects,
      education: cleanEducation,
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
      `You are a Principal Engineering Hiring Manager & Executive Resume Writer (Google / Stripe / Overleaf Jake's Resume standard).`,
      `Rewrite the candidate's summary, skill ordering, and experience/project bullets specifically for "${params.jobTitle}" at ${params.company}.`,
      `GOOGLE XYZ FORMULA & EXECUTIVE RULES:`,
      `1. ZERO FABRICATION: NEVER invent or add any skill, tool, employer, title, degree, date, or metric/number not explicitly present in BASE_RESUME.`,
      `2. SUMMARY (42–65 words, 2–3 crisp sentences): Open with the candidate's engineering identity tailored to "${params.jobTitle}", weave 4–6 exact JD-matching verified skills naturally, and highlight their strongest verified impact. No clichés ("passionate", "hardworking", "team player").`,
      `3. GOOGLE XYZ BULLETS: Rewrite every bullet using "Accomplished [X], as measured by [Y] (preserve exact verified numbers from BASE_RESUME), by doing [Z] (specific architecture/tech)".`,
      `4. SCANNABILITY: Keep each bullet crisp (16–32 words, 1–2 lines max). Start every bullet with a DISTINCT strong past-tense action verb (Architected, Engineered, Built, Optimized, Automated, Delivered, Scaled, Designed, Implemented, Shipped). NEVER repeat the same opening verb within a role/project.`,
      `5. NATURAL JD ALIGNMENT: Mirror exact terminology from JD_REQUIREMENTS where truthfully supported by BASE_RESUME. Never output raw tech-stack lists as bullets or duplicate ideas.`,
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

    const polishLlmBullets = (raw: string[], limit: number): string[] => {
      const usedVerbs = new Set<string>();
      return deduplicateBullets(raw)
        .slice(0, limit)
        .map((b, idx) => ensureStrongBulletVerb(b, idx, usedVerbs))
        .filter(Boolean);
    };

    return {
      ...params.baseResume,
      summary: parsed.summary.trim()
        ? truncateAtSentenceBoundary(parsed.summary.trim(), 480)
        : params.baseResume.summary,
      skills: mergedSkills,
      experience: params.baseResume.experience.map((exp) => ({
        ...exp,
        bullets:
          (expMap.get(exp.id)?.length ?? 0) > 0
            ? polishLlmBullets(expMap.get(exp.id)!, 4)
            : exp.bullets,
      })),
      projects: params.baseResume.projects.map((proj) => ({
        ...proj,
        bullets:
          (projMap.get(proj.projectId)?.length ?? 0) > 0
            ? polishLlmBullets(projMap.get(proj.projectId)!, 3)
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

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const validProjectIds = new Set(projects.map((p) => p.id));

    let match = this.matchingEngine.getCachedMatch(params.jobId);
    const hasStaleProjectRefs =
      Boolean(match) &&
      match!.selectedProjects.length > 0 &&
      match!.selectedProjects.every((sp) => !validProjectIds.has(sp.projectId));

    if (!match || hasStaleProjectRefs) {
      match = await this.matchingEngine.scoreJob(params.jobId, { force: true, useLlm: false });
    }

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
    let priorMissingKeywords: string[] = [];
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
        compactPass: priorFixes.some((f) => f.toLowerCase().includes('condense')),
        missingKeywords: priorMissingKeywords,
        passNumber: iter,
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
            missingKeywords: priorMissingKeywords,
            passNumber: iter,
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

      // Target 90+ ATS across 2-3 refinement passes (never stop early below 90)
      if (atsReport.score >= 90 && bestTruth.passed) {
        break;
      }

      priorFixes = atsReport.fixes;
      priorMissingKeywords = atsReport.missingKeywords;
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
    if (!filePath) {
      throw new Error(`PDF file not found on disk for version #${versionId}`);
    }
    const resolvedFile = path.resolve(filePath);
    const allowedRoot = path.resolve(this.documentsRootDir);
    const allowedPrefix = allowedRoot.endsWith(path.sep) ? allowedRoot : `${allowedRoot}${path.sep}`;
    if (!resolvedFile.startsWith(allowedPrefix)) {
      throw new Error('Document PDF path is outside the workspace documents directory.');
    }
    if (!fs.existsSync(resolvedFile)) {
      throw new Error(`PDF file not found on disk for version #${versionId}`);
    }

    const buf = fs.readFileSync(resolvedFile);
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
