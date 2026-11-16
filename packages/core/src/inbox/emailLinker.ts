import { z } from 'zod';
import type { LlmProvider } from '../llm/types';
import { extractDomainFromEmail } from './emailClassifier';

export interface LinkCandidateApplication {
  applicationId: number;
  jobId: number;
  company: string;
  title: string;
  applyUrl: string;
  canonicalUrl: string;
  applyEmail: string;
  externalThreadId: string | null;
}

export interface EmailLinkResult {
  applicationId: number | null;
  jobId: number | null;
  confidence: number;
  reason: string | null;
}

const GENERIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'wellfound.com',
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(?:inc|llc|ltd|corp|co|technologies|labs|systems|solutions)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUrlHostRoot(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.hostname.toLowerCase().replace(/^www\./, '').split('.');
    return parts.length >= 2 ? parts.slice(-2).join('.') : parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function linkEmailDeterministic(params: {
  fromEmail: string;
  threadId?: string | null;
  subject: string;
  bodyText: string;
  detectedCompany?: string;
  detectedRole?: string;
  candidates: LinkCandidateApplication[];
}): EmailLinkResult {
  const { fromEmail, threadId, subject, bodyText, detectedCompany, detectedRole, candidates } =
    params;

  if (candidates.length === 0) {
    return { applicationId: null, jobId: null, confidence: 0, reason: null };
  }

  // 1. Exact Thread ID match
  if (threadId) {
    const threadMatch = candidates.find(
      (c) => c.externalThreadId && c.externalThreadId === threadId
    );
    if (threadMatch) {
      return {
        applicationId: threadMatch.applicationId,
        jobId: threadMatch.jobId,
        confidence: 1,
        reason: `Matched Gmail/email thread ID (${threadId})`,
      };
    }
  }

  const fromLower = fromEmail.toLowerCase().trim();
  const fromDomain = extractDomainFromEmail(fromLower);
  const fromDomainRoot = fromDomain.split('.').slice(-2).join('.');
  const isGenericSender = !fromDomain || GENERIC_EMAIL_DOMAINS.has(fromDomainRoot) || GENERIC_EMAIL_DOMAINS.has(fromDomain);
  const haystack = normalizeText(`${subject} ${bodyText}`);
  const normDetectedCompany = normalizeText(detectedCompany ?? '');
  const normDetectedRole = normalizeText(detectedRole ?? '');

  let best: EmailLinkResult = {
    applicationId: null,
    jobId: null,
    confidence: 0,
    reason: null,
  };

  for (const app of candidates) {
    let score = 0;
    const reasons: string[] = [];
    const normCompany = normalizeText(app.company);
    const normTitle = normalizeText(app.title);

    // Direct reply from tracked applyEmail
    if (app.applyEmail && app.applyEmail.toLowerCase().trim() === fromLower) {
      score = Math.max(score, 0.98);
      reasons.push(`Exact applyEmail match (${app.applyEmail})`);
    }

    // Sender domain matching company name or applyUrl host
    if (!isGenericSender) {
      const domainLabel = fromDomain.split('.')[0]?.replace(/[^a-z0-9]/g, '') ?? '';
      const compactCompany = normCompany.replace(/\s+/g, '');
      const urlRoot = extractUrlHostRoot(app.applyUrl || app.canonicalUrl);
      if (
        (urlRoot && urlRoot === fromDomainRoot && !GENERIC_EMAIL_DOMAINS.has(urlRoot)) ||
        (compactCompany.length >= 3 && domainLabel && (domainLabel.includes(compactCompany) || compactCompany.includes(domainLabel)))
      ) {
        score += 0.65;
        reasons.push(`Sender domain (${fromDomain}) matches ${app.company}`);
      }
    }

    // Explicit company name detected from notification or present in subject/body
    if (normCompany.length >= 3) {
      if (normDetectedCompany && (normDetectedCompany.includes(normCompany) || normCompany.includes(normDetectedCompany))) {
        score += 0.55;
        reasons.push(`Detected company "${app.company}"`);
      } else if (haystack.includes(normCompany)) {
        score += 0.45;
        reasons.push(`Company name "${app.company}" in subject/body`);
      }
    }

    // Role title overlap
    const titleTokens = normTitle.split(' ').filter((t) => t.length >= 3);
    if (titleTokens.length > 0) {
      const targetText = normDetectedRole ? `${normDetectedRole} ${haystack}` : haystack;
      const hits = titleTokens.filter((t) => targetText.includes(t)).length;
      const ratio = hits / titleTokens.length;
      if (ratio >= 0.5) {
        score += 0.3 * ratio;
        reasons.push(`Role keywords (${hits}/${titleTokens.length})`);
      }
    }

    const clamped = Math.min(0.99, Number(score.toFixed(2)));
    if (clamped > best.confidence && clamped >= 0.45) {
      best = {
        applicationId: app.applicationId,
        jobId: app.jobId,
        confidence: clamped,
        reason: reasons.join('; '),
      };
    }
  }

  return best;
}

const LlmLinkSchema = z.object({
  applicationId: z.number().int().nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
});

export async function linkEmailToApplication(params: {
  fromEmail: string;
  threadId?: string | null;
  subject: string;
  bodyText: string;
  detectedCompany?: string;
  detectedRole?: string;
  candidates: LinkCandidateApplication[];
  llmProvider?: LlmProvider | null;
}): Promise<EmailLinkResult> {
  const det = linkEmailDeterministic(params);
  if (det.confidence >= 0.72 || params.candidates.length === 0 || !params.llmProvider) {
    return det;
  }

  try {
    const candidateLines = params.candidates
      .slice(0, 25)
      .map(
        (c) =>
          `- applicationId=${c.applicationId}: company="${c.company}", role="${c.title}", applyEmail="${c.applyEmail}"`
      )
      .join('\n');

    const prompt = [
      'Match this incoming email to the most likely job application, or return applicationId: null if unrelated.',
      `From: ${params.fromEmail}`,
      `Subject: ${params.subject}`,
      `Body snippet:\n${params.bodyText.slice(0, 1200)}`,
      `Candidate applications:\n${candidateLines}`,
      'Return JSON: { "applicationId": number|null, "confidence": number (0..1), "reason": string }.',
    ].join('\n\n');

    const res = await params.llmProvider.generate(prompt, LlmLinkSchema, {
      systemInstruction:
        'You link job-search emails strictly to existing tracked applications. Return null if no clear match exists.',
    });
    const parsed = LlmLinkSchema.safeParse(res.parsed);
    if (parsed.success && parsed.data.applicationId !== null && parsed.data.confidence >= 0.65) {
      const found = params.candidates.find((c) => c.applicationId === parsed.data.applicationId);
      if (found) {
        return {
          applicationId: found.applicationId,
          jobId: found.jobId,
          confidence: parsed.data.confidence,
          reason: `LLM match: ${parsed.data.reason}`,
        };
      }
    }
  } catch {
    // Fall back safely to deterministic link result
  }

  return det;
}
