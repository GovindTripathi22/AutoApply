import { desc, eq } from 'drizzle-orm';
import {
  type CandidateProfile,
  type FounderOutreachRecord,
  type OutreachChannel,
  type OutreachStatus,
  type ProjectRecord,
  type SkillRecord,
} from '@autoapply/shared';
import { z } from 'zod';
import { defaultSendEmail } from '../apply/strategies/emailApplyStrategy';
import type { EmailSendFn, EmailSendPayload } from '../apply/types';
import type { AutoApplyDb } from '../db/client';
import { founderOutreachTable, jobsTable } from '../db/schema';
import type { DiscoveryService } from '../discovery/discoveryService';
import { detectCandidateLevel, evaluateHardFilters } from '../discovery/hardFilter';
import { createLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { MatchingEngineService } from '../matching/matchingService';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';

const OutreachDraftLlmSchema = z.object({
  linkedinConnectionNote: z.string().min(20).max(320),
  linkedinMessage: z.string().min(40).max(2000),
  emailSubject: z.string().min(10).max(200),
  emailBody: z.string().min(60).max(4000),
});

function rowToRecord(row: typeof founderOutreachTable.$inferSelect): FounderOutreachRecord {
  return {
    id: row.id,
    jobId: row.jobId ?? null,
    company: row.company,
    startupTag: row.startupTag,
    ycBatch: row.ycBatch,
    roleTitle: row.roleTitle,
    jobUrl: row.jobUrl,
    location: sanitizeOutreachLocation(row.location),
    isActivelyHiring: Boolean(row.isActivelyHiring),
    verifiedSource: row.verifiedSource,
    founderName: row.founderName,
    founderTitle: row.founderTitle,
    founderLinkedinUrl: row.founderLinkedinUrl,
    founderEmail: row.founderEmail,
    linkedinConnectionNote: row.linkedinConnectionNote,
    linkedinMessage: row.linkedinMessage,
    emailSubject: row.emailSubject,
    emailBody: row.emailBody,
    status: row.status as OutreachStatus,
    sentAt: row.sentAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function extractStartupSignalAndFounder(job: {
  company: string;
  title: string;
  description: string;
  source: string;
  url: string;
  applyUrl: string;
  applyEmail: string;
}): {
  isStartup: boolean;
  startupTag: string;
  ycBatch: string;
  founderName: string;
  founderTitle: string;
  founderLinkedinUrl: string;
  founderEmail: string;
} {
  const combined = `${job.company}\n${job.title}\n${job.description}\n${job.url}`;

  // Detect YC batch explicitly stated in posting
  const ycBatchMatch =
    combined.match(/\bYC\s*\(?([SWFX]\d{2})\)?\b/i) ||
    combined.match(/\bY\s*Combinator\s*\(?([SWFX]\d{2})\)?/i);
  const ycMention = /\b(y\s*combinator|yc\s+[swfx]\d{2}|workatastartup\.com|ycombinator\.com)\b/i.test(
    combined
  );
  const ycBatch = ycBatchMatch?.[1] ? `YC ${ycBatchMatch[1].toUpperCase()}` : ycMention ? 'YC' : '';

  const isStartupSource = ['hn_who_is_hiring', 'wellfound', 'ashby', 'lever', 'greenhouse'].includes(
    job.source
  );
  const hasStartupText =
    /\b(startup|seed\s*(?:stage|round)?|series\s*[ab]|early[-\s]?stage|founding\s+engineer|co-?founder|founder|yc\b|y\s*combinator|backed\s+by)\b/i.test(
      combined
    );

  const isStartup = Boolean(ycBatch || ycMention || isStartupSource || hasStartupText);
  const startupTag = ycBatch || ycMention ? 'YC Startup' : 'Startup Hiring';

  // Extract explicit founder/hiring lead name ONLY when clearly named in posting
  let founderName = 'Founding Team';
  let founderTitle = 'Founder / Hiring Lead';

  const namedPatterns: Array<{ re: RegExp; title: string }> = [
    {
      re: /\b(?:i'm|i am|my name is)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)[,\s]+(?:the\s+)?(?:co-?founder|founder(?:\s*&\s*(?:ceo|cto))?|ceo|cto)\b/i,
      title: 'Founder',
    },
    {
      re: /\b([A-Z][a-z]{1,20}\s+[A-Z][a-z]{1,20})\s*(?:[-–,|()]+\s*)(?:Co-?Founder|Founder|CEO|CTO)\b/,
      title: 'Founder / Exec',
    },
    {
      re: /\b(?:Co-?Founder|Founder|CTO|CEO)\s*[:\-]\s*([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\b/,
      title: 'Founder',
    },
  ];

  for (const pat of namedPatterns) {
    const m = job.description.match(pat.re);
    if (m?.[1] && m[1].trim().length >= 3 && !/the|our|we|you|remote|full/i.test(m[1])) {
      founderName = m[1].trim();
      founderTitle = pat.title;
      break;
    }
  }

  // Extract LinkedIn profile if explicitly in posting, else build a verified LinkedIn People search for this company's founders
  const linkedinMatch = job.description.match(
    /https?:\/\/(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+/i
  );
  const founderLinkedinUrl =
    linkedinMatch?.[0] ??
    `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(
      `${job.company} founder`
    )}`;

  // Extract verified contact email ONLY if present in posting (never fabricate an email)
  let founderEmail = (job.applyEmail ?? '').trim();
  if (!founderEmail && job.applyUrl.toLowerCase().startsWith('mailto:')) {
    founderEmail = job.applyUrl.slice(7).split('?')[0].trim();
  }
  if (!founderEmail) {
    const emailMatches =
      job.description.match(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g) ?? [];
    founderEmail =
      emailMatches.find(
        (e) =>
          !/example\.com|noreply|no-reply|\.png$|\.jpg$/i.test(e)
      ) ?? '';
  }

  return {
    isStartup,
    startupTag,
    ycBatch,
    founderName,
    founderTitle,
    founderLinkedinUrl,
    founderEmail,
  };
}

function summarizeCompanyFocus(company: string, description: string): string {
  const clean = description
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sentences = clean.split(/(?<=[.!?])\s+/).filter((s) => s.length > 25 && s.length < 220);
  const best =
    sentences.find((s) =>
      /\b(build|building|platform|ai|developer|product|mission|help|automate|cloud|infrastructure)\b/i.test(
        s
      )
    ) ?? sentences[0];
  if (!best) return `${company}'s engineering work`;
  return best.length > 130 ? `${best.slice(0, 127).trim()}...` : best;
}

export function sanitizeOutreachLocation(raw: string | null | undefined, fallbackText?: string): string {
  const input = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!input) {
    if (fallbackText && /\bremote\b/i.test(fallbackText)) return 'Remote';
    return 'Remote / Flexible';
  }

  // If the string looks concatenated with role titles or sentence prose (e.g. HN comments without newline)
  const looksDirty =
    input.length > 52 ||
    /\b(developer|engineer|looking\s+for|is\s+hiring|we\s+are|join\s+us|our\s+mission)\b/i.test(input) ||
    /[a-z][A-Z][a-z]/.test(input);

  if (looksDirty) {
    const cityState = input.match(
      /\b([A-Z][a-zA-Z.-]+(?:\s+[A-Z][a-zA-Z.-]+)?,\s*(?:[A-Z]{2}|USA|US|UK|India|Canada|Germany|France|Singapore)(?:\s*\((?:In\s*Person|Hybrid|Remote|On-?site)\))?)/
    );
    if (cityState?.[1]) return cityState[1].trim();
    if (/\bremote\b/i.test(input)) return 'Remote';
    if (/\bhybrid\b/i.test(input)) return 'Hybrid';
    if (/\b(in\s*person|on-?site|onsite)\b/i.test(input)) return 'On-site';
    if (fallbackText) {
      const fbCity = fallbackText.match(
        /\b([A-Z][a-zA-Z.-]+(?:\s+[A-Z][a-zA-Z.-]+)?,\s*(?:[A-Z]{2}|USA|US|UK|India|Canada|Germany)(?:\s*\((?:In\s*Person|Hybrid|Remote|On-?site)\))?)/
      );
      if (fbCity?.[1]) return fbCity[1].trim();
      if (/\bremote\b/i.test(fallbackText)) return 'Remote';
    }
    return 'Remote / Flexible';
  }

  return input;
}

export class FounderOutreachService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly discoveryService: DiscoveryService;
  private readonly matchingEngine: MatchingEngineService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private readonly sendEmailFn?: EmailSendFn;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    projectVault: ProjectVaultService;
    discoveryService: DiscoveryService;
    matchingEngine: MatchingEngineService;
    rateLimiter: AuditAndRateLimiter;
    logger?: StructuredLogger;
    sendEmailFn?: EmailSendFn;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.discoveryService = options.discoveryService;
    this.matchingEngine = options.matchingEngine;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
    this.sendEmailFn = options.sendEmailFn;
  }

  listOutreach(params?: {
    filter?: 'all' | 'yc' | 'email_available' | 'sent';
    search?: string;
    limit?: number;
  }): FounderOutreachRecord[] {
    const rows = this.db
      .select()
      .from(founderOutreachTable)
      .orderBy(desc(founderOutreachTable.updatedAt), desc(founderOutreachTable.id))
      .all();

    const filter = params?.filter ?? 'all';
    const q = (params?.search ?? '').trim().toLowerCase();
    const limit = params?.limit ?? 100;

    return rows
      .map(rowToRecord)
      .filter((item) => {
        if (filter === 'yc' && item.startupTag !== 'YC Startup' && !item.ycBatch) {
          return false;
        }
        if (filter === 'email_available' && !item.founderEmail) {
          return false;
        }
        if (
          filter === 'sent' &&
          !['sent_email', 'opened_linkedin', 'copied'].includes(item.status)
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${item.company} ${item.roleTitle} ${item.founderName} ${item.ycBatch} ${item.location}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  private async buildTailoredOutreachCopy(params: {
    company: string;
    ycBatch: string;
    roleTitle: string;
    description: string;
    founderName: string;
    matchedSkills: string[];
    topProject: ProjectRecord | null;
    profile: CandidateProfile;
    skills: SkillRecord[];
    customNote?: string;
  }): Promise<{
    linkedinConnectionNote: string;
    linkedinMessage: string;
    emailSubject: string;
    emailBody: string;
  }> {
    const {
      company,
      ycBatch,
      roleTitle,
      description,
      founderName,
      matchedSkills,
      topProject,
      profile,
      skills,
      customNote,
    } = params;

    const level = detectCandidateLevel(profile, skills);
    const candidateName = profile.fullName || 'Candidate';
    const greetingName =
      founderName && founderName !== 'Founding Team'
        ? founderName.split(/\s+/)[0]
        : `${company} team`;

    const eduLine =
      profile.education.length > 0
        ? [
            profile.education[0].degree,
            profile.education[0].field,
            profile.education[0].endDate ? `Class of ${profile.education[0].endDate}` : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : profile.headline || 'Software Builder';

    const topSkills =
      matchedSkills.length > 0
        ? matchedSkills.slice(0, 4).join(', ')
        : skills.slice(0, 4).map((s) => s.name).join(', ');

    const projectHighlight = topProject
      ? `${topProject.title}${topProject.oneLineSummary ? ` (${topProject.oneLineSummary})` : ''}${
          topProject.metricsImpact[0] ? ` — ${topProject.metricsImpact[0]}` : ''
        }`
      : '';

    const companyFocus = summarizeCompanyFocus(company, description);

    // Try active LLM provider if configured/reachable, otherwise deterministic crafted outreach
    const settings = this.settingsStore.getSettings();
    const hasCloudCreds =
      (settings.activeProvider === 'gemini' && Boolean(this.settingsStore.getSecret('gemini_api_key'))) ||
      (settings.activeProvider === 'groq' && Boolean(this.settingsStore.getSecret('groq_api_key')));

    let ollamaOk = false;
    if (settings.activeProvider === 'ollama') {
      try {
        const res = await fetch(`${settings.ollamaBaseUrl.replace(/\/+$/, '')}/api/tags`, {
          signal: AbortSignal.timeout(450),
        });
        ollamaOk = res.ok;
      } catch {
        ollamaOk = false;
      }
    }

    if (ollamaOk || hasCloudCreds) {
      try {
        const provider = createLlmProvider(settings.activeProvider, this.settingsStore, {
          logger: this.logger,
        });
        const prompt = `Write ultra-specific, genuine founder outreach for an actively open startup role.
STRICT TRUTHFULNESS:
- ONLY mention facts present below. NEVER fabricate employers, degrees, metrics, or skills.
- Keep LinkedIn connection note <= 290 characters.
- Reference the open role, startup context, and the candidate's real project/skills.

STARTUP: ${company} ${ycBatch ? `(${ycBatch})` : ''}
OPEN ROLE: ${roleTitle}
FOUNDER/RECIPIENT: ${founderName}
STARTUP CONTEXT: ${companyFocus}
CANDIDATE: ${candidateName} (${eduLine})
EXPERIENCE LEVEL: ${level.isFresherOrEntry ? 'Fresher / Student / Entry-level' : `${level.candidateYears} yrs`}
MATCHED SKILLS: ${topSkills || 'Software Engineering'}
TOP PROJECT: ${projectHighlight || 'See GitHub portfolio'}
LINKS: ${[profile.githubUrl, profile.linkedinUrl, profile.portfolioUrl].filter(Boolean).join(', ') || 'None'}
${customNote ? `USER CUSTOM NOTE: ${customNote}` : ''}

Return JSON { "linkedinConnectionNote", "linkedinMessage", "emailSubject", "emailBody" }.`;

        const llmRes = await provider.generate(prompt, OutreachDraftLlmSchema, {
          systemInstruction:
            'You write concise, authentic founder outreach notes tailored to open startup roles. Output JSON only.',
        });
        if (llmRes.parsed) {
          return {
            linkedinConnectionNote: llmRes.parsed.linkedinConnectionNote.slice(0, 295),
            linkedinMessage: llmRes.parsed.linkedinMessage,
            emailSubject: llmRes.parsed.emailSubject,
            emailBody: llmRes.parsed.emailBody,
          };
        }
      } catch {
        // Fall through cleanly to deterministic tailored composer
      }
    }

    const batchTag = ycBatch ? ` (${ycBatch})` : '';
    const rawNote = `Hi ${greetingName}, saw ${company}${batchTag} is hiring for ${roleTitle}. I'm a ${eduLine} building with ${topSkills || 'TypeScript & React'}${topProject ? ` (built ${topProject.title})` : ''}—would love to connect & share how I can contribute.`;
    const linkedinConnectionNote =
      rawNote.length <= 295 ? rawNote : `${rawNote.slice(0, 292).trim()}...`;

    const linkedinMessage = [
      `Hi ${greetingName},`,
      '',
      `I saw ${company}${batchTag} is actively hiring for ${roleTitle} and was drawn to ${companyFocus.charAt(0).toLowerCase() + companyFocus.slice(1)}`,
      '',
      `I'm ${candidateName}${eduLine ? ` (${eduLine})` : ''}, working hands-on with ${topSkills || 'modern full-stack technologies'}.${
        projectHighlight ? ` Recently, I built ${projectHighlight}.` : ''
      }${customNote ? ` ${customNote}` : ''}`,
      '',
      `I'd love to contribute directly to ${company}'s engineering team and can share my code or complete a quick technical task right away. Are you open to a brief 10-minute chat this week?`,
      '',
      [
        'Best,',
        candidateName,
        profile.githubUrl ? `GitHub: ${profile.githubUrl}` : '',
        profile.linkedinUrl ? `LinkedIn: ${profile.linkedinUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ].join('\n');

    const emailSubject = `${roleTitle} at ${company} — ${candidateName}${topProject ? ` (${topProject.title})` : ''}`;

    const emailBody = [
      `Hi ${greetingName},`,
      '',
      `I noticed ${company}${batchTag} is currently hiring for the ${roleTitle} position, and wanted to reach out directly because ${companyFocus.charAt(0).toLowerCase() + companyFocus.slice(1)} aligns strongly with what I love building.`,
      '',
      `A bit about my background (100% hands-on):`,
      `• Education & Focus: ${eduLine}`,
      topSkills ? `• Core Stack Fit: ${topSkills}` : '',
      projectHighlight ? `• Recent Build: ${projectHighlight}` : '',
      customNote ? `• Additional Context: ${customNote}` : '',
      '',
      `I'd be excited to jump in, ship fast, and help ${company} execute on ${roleTitle}. Would you be open to a quick 10-minute call or taking a look at my GitHub / resume?`,
      '',
      'Best regards,',
      candidateName,
      [profile.email, profile.phone, profile.githubUrl, profile.linkedinUrl]
        .filter(Boolean)
        .join(' | '),
    ]
      .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
      .join('\n');

    return {
      linkedinConnectionNote,
      linkedinMessage,
      emailSubject,
      emailBody,
    };
  }

  async discoverFounders(options?: {
    fetchLive?: boolean;
    limit?: number;
  }): Promise<{
    discoveredCount: number;
    createdCount: number;
    ycCount: number;
    items: FounderOutreachRecord[];
    message: string;
  }> {
    if (options?.fetchLive) {
      // Pull fresh YC/startup postings from HN Who Is Hiring and open ATS boards
      for (const connId of ['hn_who_is_hiring', 'greenhouse', 'lever', 'ashby']) {
        try {
          await this.discoveryService.syncNow({ connectorId: connId });
        } catch {
          // Continue other startup connectors even if one network request fails
        }
      }
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const level = detectCandidateLevel(profile, skills);
    const projects = this.projectVault.listProjects();
    const cachedMatches = this.matchingEngine.getCachedMatchMap();

    const candidateJobs = this.db
      .select()
      .from(jobsTable)
      .orderBy(desc(jobsTable.matchScore), desc(jobsTable.id))
      .all()
      .filter((j) => j.status !== 'closed' && j.status !== 'skipped' && j.hardFilterPassed === 1);

    const existingOutreach = this.db.select().from(founderOutreachTable).all();
    const existingKeys = new Set(
      existingOutreach.map((r) => `${r.company.toLowerCase()}::${r.roleTitle.toLowerCase()}`)
    );

    const maxToProcess = options?.limit ?? 25;
    let discoveredCount = 0;
    let createdCount = 0;

    for (const job of candidateJobs) {
      if (discoveredCount >= maxToProcess) break;

      // Re-verify live eligibility against current profile/seniority rules
      const filterCheck = evaluateHardFilters({
        job: {
          title: job.title,
          company: job.company,
          location: job.location ?? 'Remote',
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

      if (!filterCheck.passed) continue;

      const sig = extractStartupSignalAndFounder({
        company: job.company,
        title: job.title,
        description: job.description,
        source: job.source,
        url: job.url,
        applyUrl: job.applyUrl,
        applyEmail: job.applyEmail,
      });

      if (!sig.isStartup) continue;

      const noisyTitle =
        /^https?:\/\//i.test(job.title) ||
        /\b(remote|onsite|on-?site|hybrid|in\s*person|full[-\s]?time|part[-\s]?time|north\s+america|south\s+america|europe|apac|emea|san\s+francisco|new\s+york|atlanta|boston|austin|seattle|chicago|zurich|london|berlin)\b/i.test(
          job.title
        ) ||
        /^[A-Za-z\s.-]+,\s*(?:[A-Z]{2}|US|USA|UK|EU|India|Germany|Canada)\b/i.test(job.title);
      const inferredRoleMatch = job.description.match(
        /\b((?:Senior|Sr\.?|Staff|Principal|Lead|Junior|Full[-\s]?Stack|Front[-\s]?End|Back[-\s]?End|Founding|Mobile|Platform|Solutions|Software|ML|AI|Data)(?:\s*[+\/&]\s*(?:Mobile|Web|Backend|Frontend|AI))?\s+(?:Software\s+Engineer(?:ing)?(?:\s+Intern)?|Full[-\s]?Stack\s+(?:Engineer|Developer)|Frontend\s+(?:Engineer|Developer)|Front[-\s]?End\s+(?:Engineer|Developer)|Backend\s+(?:Engineer|Developer)|Mobile\s+(?:Engineer|Developer)|Machine\s+Learning\s+Engineer|Developer|Engineer(?:\s+Intern)?))\b/i
      );
      const rawInferred = inferredRoleMatch?.[1]?.trim();
      const formattedInferred = rawInferred
        ? rawInferred
            .replace(/\b([a-z])/g, (_, ch: string) => ch.toUpperCase())
            .replace(/\b(Ai|Ml)\b/g, (m) => m.toUpperCase())
        : null;
      const cleanRoleTitle = noisyTitle
        ? formattedInferred || 'Software Engineer'
        : job.title;

      // Also skip German-only local listings and Senior inferred roles if candidate is fresher/entry
      if (/\(\s*[mwdx]\s*\/\s*[mwdx]\s*\/\s*[mwdx]\s*\)|\bwerkstudent/i.test(cleanRoleTitle)) continue;
      if (
        level.isFresherOrEntry &&
        /\b(senior|sr\.?|staff|principal|lead|architect|manager|director)\b/i.test(cleanRoleTitle) &&
        !/\b(intern|junior|jr\.?|entry|fresher|new\s*grad)\b/i.test(cleanRoleTitle)
      ) {
        continue;
      }

      discoveredCount++;
      const dedupeKey = `${job.company.toLowerCase()}::${cleanRoleTitle.toLowerCase()}`;
      if (existingKeys.has(dedupeKey)) continue;
      existingKeys.add(dedupeKey);

      const match = cachedMatches.get(job.id);
      const topProjMatch = match?.selectedProjects?.[0];
      const topProject =
        (topProjMatch ? projects.find((p) => p.id === topProjMatch.projectId) : null) ??
        projects.find((p) => p.featured) ??
        projects[0] ??
        null;

      const copy = await this.buildTailoredOutreachCopy({
        company: job.company,
        ycBatch: sig.ycBatch,
        roleTitle: cleanRoleTitle,
        description: job.description,
        founderName: sig.founderName,
        matchedSkills: match?.matchedSkills ?? [],
        topProject,
        profile,
        skills,
      });

      const nowIso = new Date().toISOString();
      this.db
        .insert(founderOutreachTable)
        .values({
          jobId: job.id,
          company: job.company,
          startupTag: sig.startupTag,
          ycBatch: sig.ycBatch,
          roleTitle: cleanRoleTitle,
          jobUrl: job.applyUrl || job.url,
          location: sanitizeOutreachLocation(job.location, job.description),
          isActivelyHiring: 1,
          verifiedSource: job.source,
          founderName: sig.founderName,
          founderTitle: sig.founderTitle,
          founderLinkedinUrl: sig.founderLinkedinUrl,
          founderEmail: sig.founderEmail,
          linkedinConnectionNote: copy.linkedinConnectionNote,
          linkedinMessage: copy.linkedinMessage,
          emailSubject: copy.emailSubject,
          emailBody: copy.emailBody,
          status: 'draft',
          sentAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      createdCount++;
    }

    const items = this.listOutreach({ filter: 'all', limit: 100 });
    const ycCount = items.filter((i) => i.startupTag === 'YC Startup' || Boolean(i.ycBatch)).length;

    const message =
      createdCount > 0
        ? `Added ${createdCount} genuine actively-hiring startup outreach draft(s) matching your eligibility (${ycCount} YC total).`
        : discoveredCount > 0
          ? `Verified ${discoveredCount} actively-hiring startup role(s) matching your profile (already in your outreach list).`
          : 'No eligible actively-hiring startup roles found yet. Sync job sources or review target roles first.';

    this.logger?.info('outreach', message, { discoveredCount, createdCount, ycCount });

    return {
      discoveredCount,
      createdCount,
      ycCount,
      items,
      message,
    };
  }

  async createCustomOutreach(params: {
    company: string;
    roleTitle: string;
    ycBatch?: string;
    location?: string;
    jobUrl?: string;
    founderName?: string;
    founderTitle?: string;
    founderEmail?: string;
    founderLinkedinUrl?: string;
    companyContext?: string;
  }): Promise<FounderOutreachRecord> {
    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const topProject = projects.find((p) => p.featured) ?? projects[0] ?? null;

    const company = params.company.trim();
    const roleTitle = params.roleTitle.trim();
    const ycBatch = (params.ycBatch ?? '').trim();
    const startupTag = ycBatch ? 'YC Startup' : 'Startup Hiring';
    const founderName = (params.founderName ?? '').trim() || 'Founding Team';
    const founderTitle = (params.founderTitle ?? '').trim() || 'Founder / Hiring Lead';
    const founderEmail = (params.founderEmail ?? '').trim();
    const founderLinkedinUrl =
      (params.founderLinkedinUrl ?? '').trim() ||
      `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(
        `${company} founder`
      )}`;
    const location = sanitizeOutreachLocation(params.location || 'Remote');

    const copy = await this.buildTailoredOutreachCopy({
      company,
      ycBatch,
      roleTitle,
      description: params.companyContext?.trim() || `${roleTitle} at ${company}`,
      founderName,
      matchedSkills: skills.slice(0, 4).map((s) => s.name),
      topProject,
      profile,
      skills,
    });

    const nowIso = new Date().toISOString();
    const inserted = this.db
      .insert(founderOutreachTable)
      .values({
        jobId: null,
        company,
        startupTag,
        ycBatch,
        roleTitle,
        jobUrl: (params.jobUrl ?? '').trim(),
        location,
        isActivelyHiring: 1,
        verifiedSource: 'manual',
        founderName,
        founderTitle,
        founderLinkedinUrl,
        founderEmail,
        linkedinConnectionNote: copy.linkedinConnectionNote,
        linkedinMessage: copy.linkedinMessage,
        emailSubject: copy.emailSubject,
        emailBody: copy.emailBody,
        status: 'draft',
        sentAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    this.logger?.info('outreach', `Created custom founder outreach for ${company} (${roleTitle})`);
    return rowToRecord(inserted);
  }

  async createOrGetForJob(jobId: number): Promise<FounderOutreachRecord> {
    const existing = this.db
      .select()
      .from(founderOutreachTable)
      .where(eq(founderOutreachTable.jobId, jobId))
      .get();
    if (existing) {
      return rowToRecord(existing);
    }

    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
    if (!job) {
      throw new Error(`Job #${jobId} not found`);
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const match = this.matchingEngine.getCachedMatch(job.id);
    const topProjMatch = match?.selectedProjects?.[0];
    const topProject =
      (topProjMatch ? projects.find((p) => p.id === topProjMatch.projectId) : null) ??
      projects.find((p) => p.featured) ??
      projects[0] ??
      null;

    const sig = extractStartupSignalAndFounder({
      company: job.company,
      title: job.title,
      description: job.description,
      source: job.source,
      url: job.url,
      applyUrl: job.applyUrl,
      applyEmail: job.applyEmail,
    });

    const copy = await this.buildTailoredOutreachCopy({
      company: job.company,
      ycBatch: sig.ycBatch,
      roleTitle: job.title,
      description: job.description,
      founderName: sig.founderName,
      matchedSkills: match?.matchedSkills ?? [],
      topProject,
      profile,
      skills,
    });

    const nowIso = new Date().toISOString();
    const inserted = this.db
      .insert(founderOutreachTable)
      .values({
        jobId: job.id,
        company: job.company,
        startupTag: sig.ycBatch ? 'YC Startup' : sig.isStartup ? 'Startup Hiring' : 'Direct Hiring Team',
        ycBatch: sig.ycBatch,
        roleTitle: job.title,
        jobUrl: job.applyUrl || job.url,
        location: sanitizeOutreachLocation(job.location, job.description),
        isActivelyHiring: 1,
        verifiedSource: job.source,
        founderName: sig.founderName,
        founderTitle: sig.founderTitle,
        founderLinkedinUrl: sig.founderLinkedinUrl,
        founderEmail: sig.founderEmail,
        linkedinConnectionNote: copy.linkedinConnectionNote,
        linkedinMessage: copy.linkedinMessage,
        emailSubject: copy.emailSubject,
        emailBody: copy.emailBody,
        status: 'draft',
        sentAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    this.logger?.info('outreach', `Prepared founder outreach for job #${job.id} (${job.company})`);
    return rowToRecord(inserted);
  }

  async regenerateMessage(outreachId: number, customNote?: string): Promise<FounderOutreachRecord> {
    const row = this.db
      .select()
      .from(founderOutreachTable)
      .where(eq(founderOutreachTable.id, outreachId))
      .get();
    if (!row) {
      throw new Error(`Founder outreach #${outreachId} not found`);
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const job = row.jobId
      ? this.db.select().from(jobsTable).where(eq(jobsTable.id, row.jobId)).get()
      : null;
    const match = row.jobId ? this.matchingEngine.getCachedMatch(row.jobId) : null;
    const topProjMatch = match?.selectedProjects?.[0];
    const topProject =
      (topProjMatch ? projects.find((p) => p.id === topProjMatch.projectId) : null) ??
      projects.find((p) => p.featured) ??
      projects[0] ??
      null;

    const copy = await this.buildTailoredOutreachCopy({
      company: row.company,
      ycBatch: row.ycBatch,
      roleTitle: row.roleTitle,
      description: job?.description ?? `${row.roleTitle} at ${row.company}`,
      founderName: row.founderName,
      matchedSkills: match?.matchedSkills ?? [],
      topProject,
      profile,
      skills,
      customNote,
    });

    const nowIso = new Date().toISOString();
    const updated = this.db
      .update(founderOutreachTable)
      .set({
        linkedinConnectionNote: copy.linkedinConnectionNote,
        linkedinMessage: copy.linkedinMessage,
        emailSubject: copy.emailSubject,
        emailBody: copy.emailBody,
        updatedAt: nowIso,
      })
      .where(eq(founderOutreachTable.id, outreachId))
      .returning()
      .get();

    return rowToRecord(updated);
  }

  updateDraft(patch: {
    outreachId: number;
    founderName?: string;
    founderTitle?: string;
    founderEmail?: string;
    founderLinkedinUrl?: string;
    linkedinConnectionNote?: string;
    linkedinMessage?: string;
    emailSubject?: string;
    emailBody?: string;
  }): FounderOutreachRecord {
    const row = this.db
      .select()
      .from(founderOutreachTable)
      .where(eq(founderOutreachTable.id, patch.outreachId))
      .get();
    if (!row) {
      throw new Error(`Founder outreach #${patch.outreachId} not found`);
    }

    const updated = this.db
      .update(founderOutreachTable)
      .set({
        founderName: patch.founderName ?? row.founderName,
        founderTitle: patch.founderTitle ?? row.founderTitle,
        founderEmail: patch.founderEmail ?? row.founderEmail,
        founderLinkedinUrl: patch.founderLinkedinUrl ?? row.founderLinkedinUrl,
        linkedinConnectionNote: patch.linkedinConnectionNote ?? row.linkedinConnectionNote,
        linkedinMessage: patch.linkedinMessage ?? row.linkedinMessage,
        emailSubject: patch.emailSubject ?? row.emailSubject,
        emailBody: patch.emailBody ?? row.emailBody,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(founderOutreachTable.id, patch.outreachId))
      .returning()
      .get();

    return rowToRecord(updated);
  }

  markAction(
    outreachId: number,
    action: OutreachStatus,
    channel?: OutreachChannel
  ): FounderOutreachRecord {
    const row = this.db
      .select()
      .from(founderOutreachTable)
      .where(eq(founderOutreachTable.id, outreachId))
      .get();
    if (!row) {
      throw new Error(`Founder outreach #${outreachId} not found`);
    }

    const nowIso = new Date().toISOString();
    const sentAt =
      action === 'sent_email' || action === 'opened_linkedin' ? nowIso : row.sentAt;

    const updated = this.db
      .update(founderOutreachTable)
      .set({
        status: action,
        sentAt,
        updatedAt: nowIso,
      })
      .where(eq(founderOutreachTable.id, outreachId))
      .returning()
      .get();

    this.rateLimiter.recordAudit({
      actionType: 'founder_outreach',
      target: `${row.company} (${channel ?? 'linkedin'})`,
      status: 'succeeded',
      details: { action, roleTitle: row.roleTitle },
    });

    return rowToRecord(updated);
  }

  async sendEmail(params: {
    outreachId: number;
    toEmail?: string;
    subject?: string;
    body?: string;
    accessToken?: string;
  }): Promise<{ item: FounderOutreachRecord; transportUsed: string }> {
    const row = this.db
      .select()
      .from(founderOutreachTable)
      .where(eq(founderOutreachTable.id, params.outreachId))
      .get();
    if (!row) {
      throw new Error(`Founder outreach #${params.outreachId} not found`);
    }

    const recipient = (params.toEmail ?? row.founderEmail).trim();
    if (!recipient || !recipient.includes('@')) {
      throw new Error(
        'No verified founder/hiring email is listed on this posting. Use the LinkedIn message tab or add the verified founder email first.'
      );
    }

    const subject = (params.subject ?? row.emailSubject).trim();
    const bodyText = (params.body ?? row.emailBody).trim();
    const settings = this.settingsStore.getSettings();
    const profile = this.profileVault.getProfile();
    const fromEmail = settings.smtpFromEmail || settings.smtpUser || profile.email;

    const transportResult = await this.rateLimiter.guardExternalAction(
      {
        actionType: 'founder_outreach',
        target: `email:${recipient}`,
        limits: {
          maxPerMinute: settings.maxExternalActionsPerMinute,
          maxPerDay: settings.maxExternalActionsPerDay,
        },
      },
      async () => {
        const transportMode = params.accessToken ? 'gmail_api' : settings.emailTransport;
        const payload: EmailSendPayload = {
          to: recipient,
          from: fromEmail,
          subject,
          bodyText,
          attachments: [],
          transport: transportMode,
        };

        if (this.sendEmailFn) {
          return this.sendEmailFn(payload);
        }

        return defaultSendEmail(
          payload,
          (key) => {
            if (key === 'gmail_access_token' && params.accessToken) return params.accessToken;
            return this.settingsStore.getSecret(key);
          },
          {
            host: settings.smtpHost,
            port: settings.smtpPort,
            secure: settings.smtpSecure,
            user: settings.smtpUser,
          }
        );
      }
    );

    const nowIso = new Date().toISOString();
    const updated = this.db
      .update(founderOutreachTable)
      .set({
        founderEmail: recipient,
        emailSubject: subject,
        emailBody: bodyText,
        status: 'sent_email',
        sentAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(founderOutreachTable.id, params.outreachId))
      .returning()
      .get();

    this.logger?.info('outreach', `Sent customized founder email to ${row.company}`, {
      recipient,
      roleTitle: row.roleTitle,
      transport: transportResult.transport,
    });

    return {
      item: rowToRecord(updated),
      transportUsed: transportResult.transport || (params.accessToken ? 'gmail_api' : settings.emailTransport),
    };
  }
}
