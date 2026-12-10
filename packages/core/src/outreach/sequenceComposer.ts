import { z } from 'zod';
import {
  gradeColdOutreachEmail,
  type CandidateProfile,
  type NormalizedJobRecord,
  type ProjectRecord,
  type SkillRecord,
} from '@autoapply/shared';
import { runRuleBasedTruthfulnessCheck } from '../documents/truthfulnessGuard';
import type { LlmProvider } from '../llm';

const SequenceDraftLlmSchema = z.object({
  waasNote: z.string().min(10).max(800),
  linkedinNote: z.string().min(10).max(400),
  emailSubject: z.string().min(5).max(200),
  emailBody: z.string().min(30).max(4000),
  followupSubject: z.string().min(5).max(200),
  followupBody: z.string().min(20).max(2500),
});

export interface SequenceDraftBundle {
  waasNote: string;
  waasMaxChars: number;
  linkedinNote: string;
  linkedinMaxChars: number;
  emailSubject: string;
  emailBody: string;
  followupSubject: string;
  followupBody: string;
  usedLlm: boolean;
  validationIssues: string[];
}

export interface ComposeSequenceDraftsParams {
  job: Pick<NormalizedJobRecord, 'company' | 'title' | 'description'> & {
    canonicalUrl?: string;
    url?: string;
  };
  founderName: string;
  founderTitle: string;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  waasMaxChars?: number;
  linkedinPremium?: boolean;
  llmProvider?: LlmProvider;
  activeModel?: string;
}

const TEMPLATE_TOKEN_RE =
  /(\{\{[^}]{1,80}\}\}|\[(?:NAME|FIRST_?NAME|COMPANY|ROLE|PROJECT|LINK|STACK|YOUR_[A-Z_]+|INSERT[^\]]*|TODO[^\]]*)\]|<(?:NAME|COMPANY|ROLE|PROJECT|LINK|YOUR_[A-Z_]+)>)/i;

const URL_RE = /https?:\/\/[^\s)>"',]+/gi;

export function detectTemplateTokens(text: string): string[] {
  const matches = new Set<string>();
  const globalRe = new RegExp(TEMPLATE_TOKEN_RE.source, 'gi');
  for (const m of (text || '').matchAll(globalRe)) {
    if (m[0]) matches.add(m[0]);
  }
  return Array.from(matches);
}

/**
 * Truncates text cleanly to <= maxChars, preferring sentence boundaries,
 * then clause/word boundaries, never returning more than maxChars.
 */
export function truncateAtSentenceBoundary(rawText: string, maxChars: number): string {
  const clean = (rawText || '').replace(/\s+/g, ' ').trim();
  if (maxChars <= 0) return '';
  if (clean.length <= maxChars) return clean;

  const slice = clean.slice(0, maxChars);

  // Prefer last full sentence ending if it keeps at least 60% of the budget
  const lastSentenceEnd = Math.max(
    slice.lastIndexOf('. '),
    slice.lastIndexOf('! '),
    slice.lastIndexOf('? ')
  );
  if (lastSentenceEnd >= Math.floor(maxChars * 0.6)) {
    return slice.slice(0, lastSentenceEnd + 1).trim();
  }

  // Next prefer ending right on a period at the end of slice
  if (slice.endsWith('.') || slice.endsWith('!') || slice.endsWith('?')) {
    return slice.trim();
  }

  // Otherwise cut cleanly on a word boundary and finish with a period
  const budget = Math.max(1, maxChars - 1);
  const wordSlice = clean.slice(0, budget);
  const lastSpace = wordSlice.lastIndexOf(' ');
  const trimmed = (lastSpace >= Math.floor(budget * 0.5) ? wordSlice.slice(0, lastSpace) : wordSlice)
    .replace(/[,;:\-–—\s]+$/, '')
    .trim();
  return `${trimmed}.`.slice(0, maxChars);
}

function collectAllowedVaultUrls(profile: CandidateProfile, projects: ProjectRecord[]): Set<string> {
  const urls = new Set<string>();
  const add = (raw?: string | null) => {
    const v = (raw || '').trim().replace(/\/+$/, '');
    if (v && /^https?:\/\//i.test(v)) {
      urls.add(v.toLowerCase());
    }
  };
  add(profile.githubUrl);
  add(profile.portfolioUrl);
  add(profile.linkedinUrl);
  for (const project of projects) {
    add(project.githubUrl);
    add(project.demoUrl);
  }
  return urls;
}

function findBestMatchingProject(
  job: Pick<NormalizedJobRecord, 'title' | 'description'>,
  projects: ProjectRecord[]
): ProjectRecord | null {
  if (projects.length === 0) return null;
  const jdLower = `${job.title} ${job.description}`.toLowerCase();
  let best = projects[0];
  let bestScore = -1;

  for (const project of projects) {
    let score = project.featured ? 2 : 0;
    if (project.demoUrl || project.githubUrl) score += 1;
    for (const tech of project.techStackTags) {
      if (tech && jdLower.includes(tech.toLowerCase())) {
        score += 3;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = project;
    }
  }
  return best ?? null;
}

function pickRelevantSkills(
  job: Pick<NormalizedJobRecord, 'title' | 'description'>,
  skills: SkillRecord[],
  project: ProjectRecord | null
): string[] {
  const jdLower = `${job.title} ${job.description}`.toLowerCase();
  const candidates = new Set<string>();
  for (const tech of project?.techStackTags ?? []) {
    if (tech.trim()) candidates.add(tech.trim());
  }
  for (const s of skills) {
    if (s.name.trim()) candidates.add(s.name.trim());
  }
  const matched = Array.from(candidates).filter((s) => jdLower.includes(s.toLowerCase()));
  const fallback = Array.from(candidates);
  const chosen = matched.length > 0 ? matched : fallback;
  return chosen.slice(0, 3);
}

function deriveSpecificContribution(
  job: Pick<NormalizedJobRecord, 'title' | 'description'>,
  skills: string[]
): string {
  const title = job.title.toLowerCase();
  const stackText = skills.slice(0, 2).join(' and ');
  if (/frontend|react|ui/i.test(title)) {
    return stackText ? `shipping clean ${stackText} product features` : 'shipping clean product UI';
  }
  if (/backend|api|platform|infra|systems/i.test(title)) {
    return stackText ? `building reliable ${stackText} services` : 'building reliable backend services';
  }
  if (/ml|ai|data/i.test(title)) {
    return stackText ? `shipping production ${stackText} pipelines` : 'shipping production ML pipelines';
  }
  return stackText ? `shipping ${stackText} product work` : 'shipping core product engineering';
}

function sanitizeFirstName(founderName: string): string {
  const clean = (founderName || '').trim();
  if (!clean || /^found(er|ing)/i.test(clean)) return '';
  return clean.split(/\s+/)[0]?.replace(/[^a-zA-Z'-]/g, '') ?? '';
}

export function validateDraftAgainstVault(params: {
  text: string;
  company: string;
  roleTitle: string;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  maxChars?: number;
}): { passed: boolean; issues: string[] } {
  const issues: string[] = [];
  const text = (params.text || '').trim();
  if (!text) {
    return { passed: false, issues: ['Draft is empty.'] };
  }

  // 1. Character cap check
  if (params.maxChars && text.length > params.maxChars) {
    issues.push(`Exceeds ${params.maxChars}-character limit (${text.length} chars).`);
  }

  // 2. Template token blocker
  const tokens = detectTemplateTokens(text);
  if (tokens.length > 0) {
    issues.push(`Contains unfilled template token(s): ${tokens.join(', ')}`);
  }

  // 3. URL verification (every URL in draft must be valid http(s) and come from the user's vault)
  const allowedUrls = collectAllowedVaultUrls(params.profile, params.projects);
  for (const m of text.matchAll(URL_RE)) {
    const rawUrl = m[0].replace(/[.,;:!?]+$/, '');
    let parsed: URL | null = null;
    try {
      parsed = new URL(rawUrl);
    } catch {
      issues.push(`Malformed URL in draft: ${rawUrl}`);
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      issues.push(`Disallowed URL scheme in draft: ${rawUrl}`);
      continue;
    }
    const normalized = rawUrl.replace(/\/+$/, '').toLowerCase();
    if (allowedUrls.size > 0 && !allowedUrls.has(normalized)) {
      issues.push(`URL not found in candidate vault: ${rawUrl}`);
    }
  }

  // 4. Truthfulness guard (no invented numbers / metrics / clichés not in vault)
  const truth = runRuleBasedTruthfulnessCheck({
    resume: {
      fullName: params.profile.fullName,
      email: params.profile.email,
      phone: params.profile.phone,
      location: params.profile.location,
      headline: params.profile.headline,
      links: [],
      summary: '',
      skills: [],
      experience: [],
      projects: [],
      education: [],
      certifications: [],
    },
    coverLetterText: text,
    profile: params.profile,
    skills: params.skills,
    projects: params.projects,
  });
  for (const v of truth.violations) {
    issues.push(`Truthfulness violation (${v.category}): ${v.claim} — ${v.reason}`);
  }

  // 5. Outreach quality check for longer drafts
  if (text.length >= 160) {
    const quality = gradeColdOutreachEmail({
      subject: `${params.roleTitle} at ${params.company}`,
      body: text,
      company: params.company,
      roleTitle: params.roleTitle,
    });
    for (const check of quality.checks) {
      if (!check.passed && check.id === 'no_placeholders') {
        issues.push(check.tip);
      }
    }
  }

  return { passed: issues.length === 0, issues };
}

function buildDeterministicDrafts(params: ComposeSequenceDraftsParams): SequenceDraftBundle {
  const waasMaxChars = params.waasMaxChars ?? 500;
  const linkedinMaxChars = params.linkedinPremium ? 300 : 200;
  const firstName = sanitizeFirstName(params.founderName);
  const greeting = firstName ? `Hi ${firstName},` : `Hi ${params.job.company} team,`;

  const project = findBestMatchingProject(params.job, params.projects);
  const relevantSkills = pickRelevantSkills(params.job, params.skills, project);
  const stackLabel = relevantSkills.join(', ') || 'TypeScript';
  const specificThing = deriveSpecificContribution(params.job, relevantSkills);
  const projectLink =
    project?.demoUrl || project?.githubUrl || params.profile.githubUrl || params.profile.portfolioUrl || '';
  const senderName = params.profile.fullName.trim() || 'Candidate';

  // 1. LinkedIn Note (strictly <= 200 default or <= 300 Premium)
  const projectClause = project
    ? projectLink
      ? `I built ${project.title} (${projectLink}) using ${stackLabel}.`
      : `I built ${project.title} using ${stackLabel}.`
    : `I work with ${stackLabel}.`;

  let linkedinNote = `${greeting} I just applied for ${params.job.title} at ${params.job.company}. ${projectClause} Happy to help with ${specificThing} and do a trial task.`;
  if (linkedinNote.length > linkedinMaxChars && project && projectLink) {
    // Try concise form while keeping project name + stack + trial task offer
    linkedinNote = `${greeting} Applied for ${params.job.title} at ${params.job.company}. Built ${project.title} (${projectLink}) with ${stackLabel}. Happy to do a trial task.`;
  }
  if (linkedinNote.length > linkedinMaxChars && project) {
    linkedinNote = `${greeting} Applied for ${params.job.title} at ${params.job.company}. Built ${project.title} with ${stackLabel}. Happy to help with ${specificThing} or do a trial task.`;
  }
  linkedinNote = truncateAtSentenceBoundary(linkedinNote, linkedinMaxChars);

  // 2. WaaS Short Note (strictly <= waasMaxChars, default 500)
  const projectSummary = project
    ? project.oneLineSummary
      ? `${project.title} (${projectLink ? `${projectLink} — ` : ''}${project.oneLineSummary})`
      : `${project.title}${projectLink ? ` (${projectLink})` : ''}`
    : `production software in ${stackLabel}`;

  const waasNoteRaw = [
    `${greeting} I'm applying for ${params.job.title} at ${params.job.company}.`,
    `Recently I built ${projectSummary} using ${stackLabel}.`,
    `I'd love to help your team with ${specificThing} and am happy to complete a short paid or unpaid trial task to demonstrate execution.`,
    `${senderName}`,
  ].join(' ');
  const waasNote = truncateAtSentenceBoundary(waasNoteRaw, waasMaxChars);

  // 3. Full Email Draft (grounded strictly in vault facts)
  const emailSubject = `${params.job.title} at ${params.job.company} — ${senderName}`;
  const linksLines: string[] = [];
  if (projectLink) linksLines.push(`- ${project?.title || 'Work'}: ${projectLink}`);
  if (params.profile.githubUrl && params.profile.githubUrl !== projectLink) {
    linksLines.push(`- GitHub: ${params.profile.githubUrl}`);
  }
  if (params.profile.portfolioUrl && params.profile.portfolioUrl !== projectLink) {
    linksLines.push(`- Portfolio: ${params.profile.portfolioUrl}`);
  }

  const emailParagraphs = [
    greeting,
    `I just applied for the ${params.job.title} role at ${params.job.company} and wanted to send a direct note.`,
    project
      ? `I built ${project.title} using ${stackLabel}${project.oneLineSummary ? ` — ${project.oneLineSummary}` : ''}.${project.metricsImpact[0] ? ` ${project.metricsImpact[0]}` : ''}`
      : `My hands-on background is in ${stackLabel}${params.profile.headline ? ` (${params.profile.headline})` : ''}.`,
    linksLines.length > 0 ? `Relevant links:\n${linksLines.join('\n')}` : '',
    `I would be glad to help with ${specificThing} and am happy to do a focused trial task if helpful. Open to a quick 15-minute chat this week?`,
    `Best,\n${senderName}`,
  ].filter(Boolean);
  const emailBody = emailParagraphs.join('\n\n');

  // 4. Single Follow-Up Draft (used 4-5 days later on the unused channel)
  const followupSubject = `Re: ${emailSubject}`;
  const followupBody = [
    greeting,
    `Following up briefly on my ${params.job.title} application at ${params.job.company} from earlier this week.`,
    project
      ? `If you're still reviewing candidates, I'd love to share a quick walkthrough of ${project.title}${projectLink ? ` (${projectLink})` : ''} or take on a small trial task.`
      : `If you're still reviewing candidates, I'd be glad to chat briefly or take on a small trial task.`,
    `Thanks for your time,\n${senderName}`,
  ].join('\n\n');

  const issues = [
    ...validateDraftAgainstVault({
      text: waasNote,
      company: params.job.company,
      roleTitle: params.job.title,
      profile: params.profile,
      skills: params.skills,
      projects: params.projects,
      maxChars: waasMaxChars,
    }).issues,
    ...validateDraftAgainstVault({
      text: linkedinNote,
      company: params.job.company,
      roleTitle: params.job.title,
      profile: params.profile,
      skills: params.skills,
      projects: params.projects,
      maxChars: linkedinMaxChars,
    }).issues,
  ];

  return {
    waasNote,
    waasMaxChars,
    linkedinNote,
    linkedinMaxChars,
    emailSubject,
    emailBody,
    followupSubject,
    followupBody,
    usedLlm: false,
    validationIssues: issues,
  };
}

export async function composeSequenceDrafts(
  params: ComposeSequenceDraftsParams
): Promise<SequenceDraftBundle> {
  const deterministic = buildDeterministicDrafts(params);

  if (!params.llmProvider) {
    return deterministic;
  }

  const projectFacts = params.projects
    .slice(0, 3)
    .map(
      (p) =>
        `- ${p.title} (${p.techStackTags.join(', ')}) ${p.demoUrl || p.githubUrl || ''}: ${p.oneLineSummary}`
    )
    .join('\n');
  const skillFacts = params.skills
    .slice(0, 12)
    .map((s) => s.name)
    .join(', ');

  const prompt = [
    'Write 4 grounded outreach drafts in strict JSON with keys: waasNote, linkedinNote, emailSubject, emailBody, followupSubject, followupBody.',
    'STRICT RULES:',
    '1. Use ONLY the candidate facts below. NEVER invent metrics, percentages, users, revenue, or companies.',
    '2. NEVER leave placeholder tokens like [Name], [Company], {{project}}, or <link>.',
    `3. waasNote MUST be <= ${deterministic.waasMaxChars} characters.`,
    `4. linkedinNote MUST be <= ${deterministic.linkedinMaxChars} characters.`,
    '5. Keep tone direct, technical, founder-to-builder, concise.',
    '',
    `Target Company: ${params.job.company}`,
    `Target Role: ${params.job.title}`,
    `Founder: ${params.founderName} (${params.founderTitle})`,
    `Candidate: ${params.profile.fullName} | ${params.profile.headline || ''}`,
    `Links: GitHub=${params.profile.githubUrl || 'none'} Portfolio=${params.profile.portfolioUrl || 'none'}`,
    `Skills: ${skillFacts}`,
    `Projects:\n${projectFacts || 'None listed'}`,
  ].join('\n');

  try {
    const res = await params.llmProvider.generate(prompt, SequenceDraftLlmSchema, {
      systemInstruction:
        'You write concise, truthful, vault-grounded founder outreach messages in strict JSON. Never invent metrics, links, or claims.',
      maxRetries: 1,
    });
    const parsed = (res.parsed ?? JSON.parse(res.text)) as Partial<SequenceDraftBundle>;

    const candidateWaas = truncateAtSentenceBoundary(
      typeof parsed.waasNote === 'string' && parsed.waasNote.trim() ? parsed.waasNote : deterministic.waasNote,
      deterministic.waasMaxChars
    );
    const candidateLi = truncateAtSentenceBoundary(
      typeof parsed.linkedinNote === 'string' && parsed.linkedinNote.trim()
        ? parsed.linkedinNote
        : deterministic.linkedinNote,
      deterministic.linkedinMaxChars
    );
    const candidateEmailSubject =
      typeof parsed.emailSubject === 'string' && parsed.emailSubject.trim()
        ? parsed.emailSubject.trim().slice(0, 200)
        : deterministic.emailSubject;
    const candidateEmailBody =
      typeof parsed.emailBody === 'string' && parsed.emailBody.trim()
        ? parsed.emailBody.trim()
        : deterministic.emailBody;
    const candidateFollowupSubject =
      typeof parsed.followupSubject === 'string' && parsed.followupSubject.trim()
        ? parsed.followupSubject.trim().slice(0, 200)
        : deterministic.followupSubject;
    const candidateFollowupBody =
      typeof parsed.followupBody === 'string' && parsed.followupBody.trim()
        ? parsed.followupBody.trim()
        : deterministic.followupBody;

    const checks = [
      validateDraftAgainstVault({
        text: candidateWaas,
        company: params.job.company,
        roleTitle: params.job.title,
        profile: params.profile,
        skills: params.skills,
        projects: params.projects,
        maxChars: deterministic.waasMaxChars,
      }),
      validateDraftAgainstVault({
        text: candidateLi,
        company: params.job.company,
        roleTitle: params.job.title,
        profile: params.profile,
        skills: params.skills,
        projects: params.projects,
        maxChars: deterministic.linkedinMaxChars,
      }),
      validateDraftAgainstVault({
        text: candidateEmailBody,
        company: params.job.company,
        roleTitle: params.job.title,
        profile: params.profile,
        skills: params.skills,
        projects: params.projects,
      }),
      validateDraftAgainstVault({
        text: candidateFollowupBody,
        company: params.job.company,
        roleTitle: params.job.title,
        profile: params.profile,
        skills: params.skills,
        projects: params.projects,
      }),
    ];

    const allIssues = checks.flatMap((c) => c.issues);
    if (allIssues.length === 0) {
      return {
        waasNote: candidateWaas,
        waasMaxChars: deterministic.waasMaxChars,
        linkedinNote: candidateLi,
        linkedinMaxChars: deterministic.linkedinMaxChars,
        emailSubject: candidateEmailSubject,
        emailBody: candidateEmailBody,
        followupSubject: candidateFollowupSubject,
        followupBody: candidateFollowupBody,
        usedLlm: true,
        validationIssues: [],
      };
    }

    // Fall back safely to vault-grounded deterministic drafts if LLM hallucinated or failed guards
    return {
      ...deterministic,
      validationIssues: [],
    };
  } catch {
    return deterministic;
  }
}
