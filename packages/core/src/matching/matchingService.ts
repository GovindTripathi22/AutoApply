import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  ExtractedJobRequirementsSchema,
  type CandidateProfile,
  type EligibilityDecision,
  type ExtractedJobRequirements,
  type JobMatchResult,
  type MatchScoreBreakdown,
  type ProjectRecord,
  type SelectedProjectMatch,
  type SkillRecord,
} from '@autoapply/shared';
import { z } from 'zod';
import { diceSimilarity } from '@autoapply/connectors';
import type { AutoApplyDb } from '../db/client';
import { applicationsTable, embeddingsTable, jobMatchesTable, jobsTable } from '../db/schema';
import { computeLocalDeterministicEmbedding, cosineSimilarity } from '../embeddings';
import { createLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
import {
  detectCandidateLevel,
  detectJobSeniority,
  evaluateHardFilters,
  extractYearsRangeFromText,
  stripHtmlForFiltering,
} from '../discovery/hardFilter';

const KNOWN_TECH_TERMS = [
  'TypeScript',
  'JavaScript',
  'Python',
  'Go',
  'Rust',
  'Java',
  'C++',
  'C#',
  'SQL',
  'HTML',
  'CSS',
  'React',
  'Next.js',
  'Node.js',
  'Express',
  'FastAPI',
  'Django',
  'Flask',
  'Spring Boot',
  'PostgreSQL',
  'SQLite',
  'MySQL',
  'MongoDB',
  'Redis',
  'Firebase',
  'GraphQL',
  'REST',
  'REST APIs',
  'Webhooks',
  'Microservices',
  'Docker',
  'Kubernetes',
  'AWS',
  'GCP',
  'Azure',
  'Terraform',
  'Electron',
  'Playwright',
  'Drizzle',
  'Prisma',
  'Tailwind CSS',
  'Vite',
  'PyTorch',
  'TensorFlow',
  'Scikit-Learn',
  'LangChain',
  'LlamaIndex',
  'RAG',
  'LLM',
  'AI Agents',
  'Multi-Agent',
  'MCP',
  'NLP',
  'Embeddings',
  'Vector Database',
  'Machine Learning',
  'Deep Learning',
  'Distributed Systems',
  'System Design',
  'Data Structures',
  'Algorithms',
  'Data Engineering',
  'CI/CD',
  'Linux',
  'Git',
  'GitHub',
  'Apache Spark',
  'Kafka',
  'Swift',
  'Kotlin',
];

const CURATED_ENGINEERING_KEYWORDS: string[] = [
  'Software Engineering',
  'Full-Stack',
  'Backend',
  'Frontend',
  'APIs',
  'Distributed Systems',
  'System Design',
  'Microservices',
  'Cloud',
  'Databases',
  'AI',
  'Generative AI',
  'LLMs',
  'Embeddings',
  'Agents',
  'RAG',
  'Machine Learning',
  'Deep Learning',
  'Evaluation',
  'Testing',
  'Automation',
  'Scalability',
  'Reliability',
  'Performance',
  'Security',
  'Infrastructure',
  'Data Pipelines',
  'Algorithms',
  'Data Structures',
  'Computer Science',
];

const RED_FLAG_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(requires?\s+(?:active\s+)?(?:security\s+)?clearance|ts\/sci)\b/i, label: 'Requires security clearance' },
  { pattern: /\b(u\.?s\.?\s+citizens?\s+only|us\s+citizenship\s+required)\b/i, label: 'US citizenship only' },
  { pattern: /\b(no\s+(?:visa\s+)?sponsorship|unable\s+to\s+sponsor)\b/i, label: 'No visa sponsorship' },
  { pattern: /\b(unpaid|commission\s+only|equity\s+only)\b/i, label: 'Unpaid / commission-only compensation' },
  { pattern: /\b(relocation\s+required|must\s+relocate)\b/i, label: 'Mandatory relocation' },
];

const ProjectRerankSchema = z.object({
  selections: z
    .array(
      z.object({
        projectId: z.number().int(),
        reason: z.string(),
      })
    )
    .max(4),
});

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function jaccardOverlap(a: string[], b: string[]): number {
  const setA = new Set(a.map((x) => x.toLowerCase()));
  const setB = new Set(b.map((x) => x.toLowerCase()));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  return intersection / new Set([...setA, ...setB]).size;
}

export class MatchingEngineService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private ollamaReachableCache: { url: string; ok: boolean; checkedAt: number } | null = null;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    projectVault: ProjectVaultService;
    rateLimiter: AuditAndRateLimiter;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
  }

  markAllMatchesStale(): void {
    this.db.update(jobMatchesTable).set({ stale: 1 }).run();
    this.logger?.info('matching', 'Marked cached job matches stale after profile/vault update');
  }

  getCachedMatch(jobId: number): JobMatchResult | null {
    const row = this.db
      .select()
      .from(jobMatchesTable)
      .where(eq(jobMatchesTable.jobId, jobId))
      .get();
    if (!row) return null;
    return this.hydrateMatchRow(row);
  }

  getCachedMatchMap(): Map<number, JobMatchResult> {
    const rows = this.db.select().from(jobMatchesTable).all();
    const map = new Map<number, JobMatchResult>();
    for (const row of rows) {
      map.set(row.jobId, this.hydrateMatchRow(row));
    }
    return map;
  }

  private hydrateMatchRow(row: typeof jobMatchesTable.$inferSelect): JobMatchResult {
    return {
      jobId: row.jobId,
      score: Math.round(row.score),
      breakdown: JSON.parse(row.breakdownJson) as MatchScoreBreakdown,
      matchedSkills: JSON.parse(row.matchedSkillsJson) as string[],
      missingSkills: JSON.parse(row.missingSkillsJson) as string[],
      redFlags: JSON.parse(row.redFlagsJson) as string[],
      hardFailReasons: JSON.parse(row.hardFailReasonsJson) as string[],
      eligibilityDecision: row.eligibilityDecision as EligibilityDecision,
      extractedRequirements: JSON.parse(
        row.extractedRequirementsJson
      ) as ExtractedJobRequirements,
      selectedProjects: JSON.parse(row.selectedProjectsJson) as SelectedProjectMatch[],
      profileUpdatedAt: row.profileUpdatedAt,
      scoredAt: row.scoredAt,
      stale: Boolean(row.stale),
    };
  }

  extractRequirementsDeterministic(
    title: string,
    description: string,
    candidateSkills: SkillRecord[]
  ): ExtractedJobRequirements {
    const plainDesc = stripHtmlForFiltering(description);
    const combined = `${title}\n${plainDesc}`;
    const combinedLower = combined.toLowerCase();

    const dictionary = Array.from(
      new Set([...KNOWN_TECH_TERMS, ...candidateSkills.map((s) => s.name)])
    );

    const mustHaveSkills: string[] = [];
    const niceToHaveSkills: string[] = [];

    const niceSectionMatch = combined.match(
      /(?:nice to have|preferred|bonus|plus)[:\s\S]{0,600}/i
    );
    const niceSectionLower = niceSectionMatch ? niceSectionMatch[0].toLowerCase() : '';

    for (const term of dictionary) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
      if (regex.test(combined)) {
        if (niceSectionLower && regex.test(niceSectionLower) && mustHaveSkills.length >= 2) {
          niceToHaveSkills.push(term);
        } else {
          mustHaveSkills.push(term);
        }
      }
    }

    const { minYears, maxYears } = extractYearsRangeFromText(combined);
    const senioritySignals = detectJobSeniority(title, plainDesc);
    const seniority: ExtractedJobRequirements['seniority'] = senioritySignals.level;

    let domain = 'general';
    if (/\b(ai|llm|machine learning|ml|nlp)\b/i.test(combinedLower)) domain = 'AI / ML';
    else if (/\b(fullstack|full-stack|full stack)\b/i.test(combinedLower)) domain = 'Full-Stack';
    else if (/\b(backend|distributed|api)\b/i.test(combinedLower)) domain = 'Backend';
    else if (/\b(frontend|react|ui|web)\b/i.test(combinedLower)) domain = 'Frontend';
    else if (/\b(devops|sre|infrastructure|cloud|platform)\b/i.test(combinedLower)) domain = 'DevOps / Cloud';
    else if (/\b(data|analytics|pipeline|etl)\b/i.test(combinedLower)) domain = 'Data';

    const redFlags: string[] = [];
    for (const rf of RED_FLAG_PATTERNS) {
      if (rf.pattern.test(combined)) {
        redFlags.push(rf.label);
      }
    }

    // Extract genuine technical & engineering domain keywords present in JD (never random capitalized prose)
    const matchedDomainKeywords: string[] = [];
    for (const kw of CURATED_ENGINEERING_KEYWORDS) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(combined)) {
        matchedDomainKeywords.push(kw);
      }
    }

    const keywordMatches = Array.from(
      new Set([
        ...mustHaveSkills,
        ...niceToHaveSkills,
        ...matchedDomainKeywords,
      ])
    ).slice(0, 18);

    const workAuthMatch = combined.match(
      /(?:work authorization|visa sponsorship|us citizen|security clearance|eligible to work[^.\n]{0,80})/i
    );

    return {
      mustHaveSkills: mustHaveSkills.slice(0, 12),
      niceToHaveSkills: niceToHaveSkills.slice(0, 8),
      minYearsExperience: minYears,
      maxYearsExperience: maxYears,
      seniority,
      domain,
      keywords: keywordMatches,
      redFlags,
      workAuthRequirement: workAuthMatch ? workAuthMatch[0].trim() : '',
      extractedBy: 'deterministic',
    };
  }

  private async isOllamaReachable(baseUrl: string): Promise<boolean> {
    const now = Date.now();
    if (
      this.ollamaReachableCache &&
      this.ollamaReachableCache.url === baseUrl &&
      now - this.ollamaReachableCache.checkedAt < 15_000
    ) {
      return this.ollamaReachableCache.ok;
    }
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(500),
      });
      const ok = res.ok;
      this.ollamaReachableCache = { url: baseUrl, ok, checkedAt: now };
      return ok;
    } catch {
      this.ollamaReachableCache = { url: baseUrl, ok: false, checkedAt: now };
      return false;
    }
  }

  async extractRequirements(params: {
    title: string;
    company: string;
    description: string;
    candidateSkills: SkillRecord[];
    useLlm?: boolean;
  }): Promise<ExtractedJobRequirements> {
    const deterministic = this.extractRequirementsDeterministic(
      params.title,
      params.description,
      params.candidateSkills
    );

    if (params.useLlm === false) {
      return deterministic;
    }

    const settings = this.settingsStore.getSettings();
    const providerId = settings.activeProvider;
    const provider = createLlmProvider(providerId, this.settingsStore, { logger: this.logger });

    const hasCloudCreds =
      (providerId === 'gemini' && Boolean(this.settingsStore.getSecret('gemini_api_key'))) ||
      (providerId === 'groq' && Boolean(this.settingsStore.getSecret('groq_api_key')));

    if (providerId === 'ollama') {
      if (!(await this.isOllamaReachable(settings.ollamaBaseUrl))) {
        return deterministic;
      }
    } else if (!hasCloudCreds) {
      return deterministic;
    }

    try {
      const prompt = [
        `Extract structured job requirements strictly from the Job Description below.`,
        `Preserve exact keyword phrases as written in the JD. Flag any red flags (e.g., "requires clearance", "US citizenship only", "no visa sponsorship", "unpaid").`,
        `Title: ${params.title}`,
        `Company: ${params.company}`,
        `Description:\n${params.description.slice(0, 6500)}`,
      ].join('\n\n');

      const res = await provider.generate(prompt, ExtractedJobRequirementsSchema, {
        systemInstruction:
          'You extract structured technical hiring requirements from job descriptions. Return valid JSON matching the schema.',
      });

      const parsed = ExtractedJobRequirementsSchema.parse(res.parsed);
      return {
        ...parsed,
        mustHaveSkills:
          parsed.mustHaveSkills.length > 0 ? parsed.mustHaveSkills : deterministic.mustHaveSkills,
        redFlags: Array.from(new Set([...parsed.redFlags, ...deterministic.redFlags])),
        extractedBy: `llm:${providerId}`,
      };
    } catch {
      return deterministic;
    }
  }

  private computeLocationRemoteFit(
    job: typeof jobsTable.$inferSelect,
    profile: CandidateProfile
  ): number {
    const prefs = profile.preferences;
    const isRemote = Boolean(job.remoteFlag) || job.remoteType === 'remote';
    if (prefs.remotePreference === 'remote') {
      if (isRemote) return 100;
      if (job.remoteType === 'hybrid') return 55;
      return 20;
    }
    if (prefs.remotePreference === 'hybrid') {
      if (job.remoteType === 'hybrid' || isRemote) return 95;
    }
    if (prefs.preferredLocations.length === 0) {
      return 85;
    }
    if (isRemote) return 95;
    const loc = (job.location ?? '').toLowerCase();
    const matched = prefs.preferredLocations.some((p) => {
      const t = p.trim().toLowerCase();
      return t && (loc.includes(t) || t.includes(loc));
    });
    if (matched) return 100;
    return prefs.relocation ? 70 : 30;
  }

  private computeExperienceFit(
    reqs: ExtractedJobRequirements,
    profile: CandidateProfile,
    skills: SkillRecord[]
  ): number {
    const level = detectCandidateLevel(profile, skills);
    const candidateYears = level.candidateYears;

    if (reqs.minYearsExperience === null && reqs.maxYearsExperience === null) {
      if (level.isFresherOrEntry) {
        if (reqs.seniority === 'intern' || reqs.seniority === 'junior') return 100;
        if (
          reqs.seniority === 'senior' ||
          reqs.seniority === 'staff' ||
          reqs.seniority === 'lead'
        ) {
          return 15;
        }
        return 92;
      }
      if (reqs.seniority === 'intern' && candidateYears > 3) return 55;
      if (reqs.seniority === 'staff' && candidateYears < 5) return 50;
      if (reqs.seniority === 'senior' && candidateYears < 3) return 45;
      return 85;
    }

    const min = reqs.minYearsExperience ?? 0;
    const max = reqs.maxYearsExperience ?? min + 5;
    if (level.isFresherOrEntry && min <= 1) return 100;
    if (candidateYears >= min && candidateYears <= max + 2) return 100;
    if (candidateYears < min) {
      const gap = min - candidateYears;
      return Math.max(15, Math.round(100 - gap * 22));
    }
    return 82;
  }

  private computeTitleSimilarity(title: string, profile: CandidateProfile): number {
    const targets = [...profile.preferences.targetRoles];
    if (profile.headline) targets.push(profile.headline);
    if (targets.length === 0) return 75;

    let best = 0;
    const titleTokens = tokenize(title);
    for (const target of targets) {
      const targetTokens = tokenize(target);
      const tokenOverlap = jaccardOverlap(titleTokens, targetTokens);
      const dice = diceSimilarity(title, target);
      const substringHit =
        title.toLowerCase().includes(target.toLowerCase()) ||
        target.toLowerCase().includes(title.toLowerCase())
          ? 0.85
          : 0;
      const combined = Math.max(tokenOverlap, dice, substringHit);
      if (combined > best) best = combined;
    }
    return Math.min(100, Math.round(45 + best * 55));
  }

  private selectTopProjects(params: {
    jobText: string;
    reqs: ExtractedJobRequirements;
    projects: ProjectRecord[];
  }): SelectedProjectMatch[] {
    const { jobText, reqs, projects } = params;
    if (projects.length === 0) return [];

    const jdVec = computeLocalDeterministicEmbedding(
      `${jobText} ${reqs.mustHaveSkills.join(' ')} ${reqs.keywords.join(' ')}`,
      128
    );

    const embRows = this.db
      .select()
      .from(embeddingsTable)
      .where(eq(embeddingsTable.entityType, 'project'))
      .all();
    const embMap = new Map(embRows.map((r) => [r.entityId, r]));

    const reqSkills = new Set(
      [...reqs.mustHaveSkills, ...reqs.niceToHaveSkills].map((s) => s.toLowerCase())
    );

    const scored = projects.map((proj) => {
      const corpus = [
        proj.title,
        proj.oneLineSummary,
        proj.problem,
        proj.solution,
        proj.detailedDescription,
        proj.techStackTags.join(' '),
        proj.domainTags.join(' '),
        proj.metricsImpact.join(' '),
      ]
        .filter(Boolean)
        .join(' | ');

      const stored = embMap.get(proj.id);
      let embSim = 0;
      if (stored && stored.model === 'local-bow-128') {
        try {
          embSim = cosineSimilarity(jdVec, JSON.parse(stored.vectorJson) as number[]);
        } catch {
          embSim = cosineSimilarity(jdVec, computeLocalDeterministicEmbedding(corpus, 128));
        }
      } else {
        embSim = cosineSimilarity(jdVec, computeLocalDeterministicEmbedding(corpus, 128));
      }

      const overlapTech = proj.techStackTags.filter((t) =>
        reqSkills.has(t.toLowerCase())
      );
      const techBoost = reqSkills.size > 0 ? Math.min(0.25, overlapTech.length * 0.06) : 0;
      const featuredTieBoost = proj.featured ? 0.12 : 0;
      const baseScore = embSim + techBoost + featuredTieBoost;

      const reasonParts: string[] = [];
      if (overlapTech.length > 0) {
        reasonParts.push(`Matches ${overlapTech.slice(0, 4).join(', ')}`);
      }
      if (proj.metricsImpact[0]) {
        reasonParts.push(`Impact: ${proj.metricsImpact[0]}`);
      } else if (proj.oneLineSummary) {
        reasonParts.push(proj.oneLineSummary);
      }
      if (proj.featured) {
        reasonParts.push('Featured vault project');
      }

      return {
        project: proj,
        embSim,
        baseScore,
        reason: reasonParts.join(' · ') || 'Aligned architecture and technical stack',
      };
    });

    // Diversity-aware greedy selection (top 3-4)
    scored.sort((a, b) => b.baseScore - a.baseScore);
    const remaining = [...scored];
    const selected: typeof scored = [];
    const targetCount = Math.min(4, scored.length);

    while (selected.length < targetCount && remaining.length > 0) {
      let bestIdx = 0;
      let bestAdjusted = -Infinity;

      for (let i = 0; i < remaining.length; i++) {
        const candidate = remaining[i];
        let maxOverlap = 0;
        for (const chosen of selected) {
          const domOverlap = jaccardOverlap(
            candidate.project.domainTags,
            chosen.project.domainTags
          );
          const stackOverlap = jaccardOverlap(
            candidate.project.techStackTags,
            chosen.project.techStackTags
          );
          const titleOverlap = diceSimilarity(candidate.project.title, chosen.project.title);
          const pairSim = 0.45 * domOverlap + 0.35 * stackOverlap + 0.2 * titleOverlap;
          if (pairSim > maxOverlap) maxOverlap = pairSim;
        }
        // Penalize near-identical projects to guarantee portfolio diversity
        const diversityPenalty = maxOverlap * 0.28;
        const adjusted = candidate.baseScore - diversityPenalty;
        if (adjusted > bestAdjusted) {
          bestAdjusted = adjusted;
          bestIdx = i;
        }
      }

      const [picked] = remaining.splice(bestIdx, 1);
      selected.push(picked);
    }

    return selected.map((item) => ({
      projectId: item.project.id,
      title: item.project.title,
      oneLineSummary: item.project.oneLineSummary,
      featured: item.project.featured,
      domainTags: item.project.domainTags,
      techStackTags: item.project.techStackTags,
      embeddingScore: Number(item.embSim.toFixed(3)),
      finalRankScore: Number(item.baseScore.toFixed(3)),
      reason: item.reason,
    }));
  }

  private async maybeRerankProjectsWithLlm(params: {
    title: string;
    company: string;
    reqs: ExtractedJobRequirements;
    candidates: SelectedProjectMatch[];
  }): Promise<SelectedProjectMatch[]> {
    if (params.candidates.length <= 1) return params.candidates;
    const settings = this.settingsStore.getSettings();
    const providerId = settings.activeProvider;
    const hasCloudCreds =
      (providerId === 'gemini' && Boolean(this.settingsStore.getSecret('gemini_api_key'))) ||
      (providerId === 'groq' && Boolean(this.settingsStore.getSecret('groq_api_key')));
    if (providerId === 'ollama') {
      if (!(await this.isOllamaReachable(settings.ollamaBaseUrl))) {
        return params.candidates;
      }
    } else if (!hasCloudCreds) {
      return params.candidates;
    }

    try {
      const provider = createLlmProvider(providerId, this.settingsStore, { logger: this.logger });
      const prompt = [
        `Re-rank these candidate portfolio projects for "${params.title}" at ${params.company}.`,
        `Must-have skills: ${params.reqs.mustHaveSkills.join(', ')}`,
        `Keep diversity and prefer featured projects on ties. Only cite facts present below; never fabricate metrics or tech.`,
        JSON.stringify(params.candidates, null, 2),
      ].join('\n\n');

      const res = await provider.generate(prompt, ProjectRerankSchema, {
        systemInstruction:
          'Return JSON { "selections": [{ "projectId": number, "reason": string }] } ordered best to fourth.',
      });

      const parsed = ProjectRerankSchema.parse(res.parsed);
      const byId = new Map(params.candidates.map((c) => [c.projectId, c]));
      const reordered: SelectedProjectMatch[] = [];
      for (const s of parsed.selections) {
        const match = byId.get(s.projectId);
        if (match && !reordered.some((r) => r.projectId === s.projectId)) {
          reordered.push({ ...match, reason: s.reason || match.reason });
        }
      }
      for (const c of params.candidates) {
        if (reordered.length < 4 && !reordered.some((r) => r.projectId === c.projectId)) {
          reordered.push(c);
        }
      }
      return reordered.slice(0, 4);
    } catch {
      return params.candidates;
    }
  }

  async scoreJob(
    jobId: number,
    options?: { force?: boolean; useLlm?: boolean }
  ): Promise<JobMatchResult> {
    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
    if (!job) {
      throw new Error(`Job #${jobId} not found`);
    }

    const profile = this.profileVault.getProfile();
    const cached = this.getCachedMatch(jobId);
    if (
      cached &&
      !options?.force &&
      !cached.stale &&
      cached.profileUpdatedAt === profile.updatedAt
    ) {
      return cached;
    }

    const settings = this.settingsStore.getSettings();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();

    const reqs = await this.extractRequirements({
      title: job.title,
      company: job.company,
      description: job.description,
      candidateSkills: skills,
      useLlm: options?.useLlm,
    });

    // Candidate skill corpus (Vault skills + project tech stack + experience text)
    const candidateSkillTerms = new Set<string>();
    for (const s of skills) candidateSkillTerms.add(s.name.toLowerCase());
    for (const p of projects) {
      for (const t of p.techStackTags) candidateSkillTerms.add(t.toLowerCase());
    }
    const expTextLower = profile.experience
      .map((e) => `${e.title} ${e.bullets.join(' ')}`)
      .join(' ')
      .toLowerCase();

    const matchedSkills: string[] = [];
    const missingSkills: string[] = [];
    const evalSkills =
      reqs.mustHaveSkills.length > 0 ? reqs.mustHaveSkills : reqs.niceToHaveSkills;

    for (const skill of evalSkills) {
      const lower = skill.toLowerCase();
      const matched =
        candidateSkillTerms.has(lower) ||
        Array.from(candidateSkillTerms).some(
          (cs) => cs.includes(lower) || lower.includes(cs)
        ) ||
        expTextLower.includes(lower);
      if (matched) {
        matchedSkills.push(skill);
      } else {
        missingSkills.push(skill);
      }
    }

    const experienceFit = this.computeExperienceFit(reqs, profile, skills);
    const locationRemoteFit = this.computeLocationRemoteFit(job, profile);
    const titleSimilarity = this.computeTitleSimilarity(job.title, profile);

    const hasCandidateContext =
      skills.length > 0 ||
      projects.length > 0 ||
      profile.experience.length > 0 ||
      profile.preferences.targetRoles.length > 0 ||
      Boolean(profile.headline.trim());

    const mustHaveCoverage =
      evalSkills.length === 0
        ? !hasCandidateContext
          ? 25
          : titleSimilarity >= 70
            ? 75
            : 45
        : Math.min(
            100,
            Math.round((matchedSkills.length / Math.min(evalSkills.length, 6)) * 100)
          );

    // Profile + project embedding similarity against JD
    const profileCorpus = [
      profile.headline,
      profile.summary,
      profile.preferences.targetRoles.join(' '),
      skills.map((s) => `${s.name} (${s.years}y)`).join(' '),
      projects.map((p) => `${p.title} ${p.oneLineSummary} ${p.techStackTags.join(' ')}`).join(' '),
      profile.experience.map((e) => `${e.title} ${e.bullets.join(' ')}`).join(' '),
      profile.education.map((ed) => `${ed.degree} ${ed.field} ${ed.school}`).join(' '),
    ]
      .filter(Boolean)
      .join(' | ');

    const jdCorpus = `${job.title} ${job.company} ${job.description.slice(0, 4000)}`;
    const rawEmbSim = profileCorpus.trim()
      ? cosineSimilarity(
          computeLocalDeterministicEmbedding(jdCorpus, 128),
          computeLocalDeterministicEmbedding(profileCorpus, 128)
        )
      : 0.25;
    // Calibrate sparse cosine values into intuitive 0-100 scale when real skill/title alignment exists
    const alignmentBonus = matchedSkills.length > 0 || titleSimilarity >= 72 ? Math.min(18, matchedSkills.length * 4) : 0;
    const embeddingSimilarity = Math.min(100, Math.max(0, Math.round(rawEmbSim * 185 + alignmentBonus)));

    const breakdown: MatchScoreBreakdown = {
      embeddingSimilarity,
      mustHaveCoverage,
      experienceFit,
      locationRemoteFit,
      titleSimilarity,
    };

    const weightedScore = Math.round(
      breakdown.embeddingSimilarity * 0.28 +
        breakdown.mustHaveCoverage * 0.32 +
        breakdown.experienceFit * 0.16 +
        breakdown.locationRemoteFit * 0.14 +
        breakdown.titleSimilarity * 0.1
    );

    const hardFilter = evaluateHardFilters({
      job: {
        title: job.title,
        company: job.company,
        location: job.location ?? 'Unspecified',
        remoteFlag: Boolean(job.remoteFlag),
        remoteType: (job.remoteType as 'remote' | 'hybrid' | 'onsite' | 'unknown') ?? 'unknown',
        description: job.description,
        salaryMin: job.salaryMin,
        salaryMax: job.salaryMax,
        salaryCurrency: job.salaryCurrency,
        applyUrl: job.applyUrl || job.canonicalUrl || job.url,
        applyEmail: job.applyEmail ?? '',
        postedAt: job.postedAt || undefined,
        source: job.source,
      },
      profile,
      skills,
    });

    const initialProjects = this.selectTopProjects({
      jobText: jdCorpus,
      reqs,
      projects,
    });
    const selectedProjects =
      options?.useLlm === false
        ? initialProjects
        : await this.maybeRerankProjectsWithLlm({
            title: job.title,
            company: job.company,
            reqs,
            candidates: initialProjects,
          });

    const hasDisqualifyingRedFlag = reqs.redFlags.some((rf) =>
      /clearance|citizenship|no visa sponsorship|unpaid|commission/i.test(rf)
    );

    let eligibilityDecision: EligibilityDecision = 'skipped';
    if (!hardFilter.passed || hasDisqualifyingRedFlag) {
      eligibilityDecision = 'skipped';
    } else if (weightedScore >= settings.matchEligibilityThreshold) {
      eligibilityDecision = 'eligible';
    } else if (weightedScore >= settings.matchBorderlineThreshold) {
      eligibilityDecision = 'review_queue';
    } else {
      eligibilityDecision = 'skipped';
    }

    const now = new Date().toISOString();
    const result: JobMatchResult = {
      jobId,
      score: Math.min(100, Math.max(0, weightedScore)),
      breakdown,
      matchedSkills,
      missingSkills,
      redFlags: reqs.redFlags,
      hardFailReasons: hardFilter.reasons,
      eligibilityDecision,
      extractedRequirements: reqs,
      selectedProjects,
      profileUpdatedAt: profile.updatedAt,
      scoredAt: now,
      stale: false,
    };

    this.db
      .insert(jobMatchesTable)
      .values({
        jobId,
        score: result.score,
        breakdownJson: JSON.stringify(result.breakdown),
        extractedRequirementsJson: JSON.stringify(result.extractedRequirements),
        matchedSkillsJson: JSON.stringify(result.matchedSkills),
        missingSkillsJson: JSON.stringify(result.missingSkills),
        redFlagsJson: JSON.stringify(result.redFlags),
        hardFailReasonsJson: JSON.stringify(result.hardFailReasons),
        eligibilityDecision: result.eligibilityDecision,
        selectedProjectsJson: JSON.stringify(result.selectedProjects),
        profileUpdatedAt: result.profileUpdatedAt,
        scoredAt: result.scoredAt,
        stale: 0,
      })
      .onConflictDoUpdate({
        target: jobMatchesTable.jobId,
        set: {
          score: result.score,
          breakdownJson: JSON.stringify(result.breakdown),
          extractedRequirementsJson: JSON.stringify(result.extractedRequirements),
          matchedSkillsJson: JSON.stringify(result.matchedSkills),
          missingSkillsJson: JSON.stringify(result.missingSkills),
          redFlagsJson: JSON.stringify(result.redFlags),
          hardFailReasonsJson: JSON.stringify(result.hardFailReasons),
          eligibilityDecision: result.eligibilityDecision,
          selectedProjectsJson: JSON.stringify(result.selectedProjects),
          profileUpdatedAt: result.profileUpdatedAt,
          scoredAt: result.scoredAt,
          stale: 0,
        },
      })
      .run();

    // Update jobs table score & eligibility status (preserve closed/applied)
    const nextStatus =
      job.status === 'closed' || job.status === 'applied'
        ? job.status
        : result.eligibilityDecision;

    this.db
      .update(jobsTable)
      .set({
        matchScore: result.score,
        status: nextStatus,
        hardFilterPassed: hardFilter.passed ? 1 : 0,
        hardFilterReasonsJson: JSON.stringify(hardFilter.reasons),
      })
      .where(eq(jobsTable.id, jobId))
      .run();

    // Retire stale unsubmitted review/queued applications when a job is filtered out
    if (nextStatus === 'skipped') {
      this.db
        .update(applicationsTable)
        .set({
          status: 'cancelled',
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(applicationsTable.jobId, jobId),
            inArray(applicationsTable.status, ['queued', 'needs_review'])
          )
        )
        .run();
    }

    this.rateLimiter.recordAudit({
      actionType: 'match_score',
      target: `job:${jobId}`,
      status: 'succeeded',
      details: {
        score: result.score,
        decision: result.eligibilityDecision,
        extractedBy: reqs.extractedBy,
      },
    });

    return result;
  }

  async rescoreAll(options?: {
    onlyStaleOrUnscored?: boolean;
    useLlm?: boolean;
  }): Promise<{
    scoredCount: number;
    eligibleCount: number;
    reviewQueueCount: number;
    skippedCount: number;
  }> {
    const allJobs = this.db
      .select()
      .from(jobsTable)
      .orderBy(desc(jobsTable.id))
      .all()
      .filter((j) => j.status !== 'closed' && j.status !== 'applied');

    const cachedMap = this.getCachedMatchMap();
    const profile = this.profileVault.getProfile();

    let scoredCount = 0;
    let eligibleCount = 0;
    let reviewQueueCount = 0;
    let skippedCount = 0;

    for (const job of allJobs) {
      const existing = cachedMap.get(job.id);
      if (
        options?.onlyStaleOrUnscored &&
        existing &&
        !existing.stale &&
        existing.profileUpdatedAt === profile.updatedAt
      ) {
        continue;
      }

      const res = await this.scoreJob(job.id, {
        force: !options?.onlyStaleOrUnscored,
        useLlm: options?.useLlm,
      });
      scoredCount++;
      if (res.eligibilityDecision === 'eligible') eligibleCount++;
      else if (res.eligibilityDecision === 'review_queue') reviewQueueCount++;
      else skippedCount++;
    }

    this.logger?.info('matching', `Re-scored ${scoredCount} jobs`, {
      eligibleCount,
      reviewQueueCount,
      skippedCount,
    });

    return { scoredCount, eligibleCount, reviewQueueCount, skippedCount };
  }
}
