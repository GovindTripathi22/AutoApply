import crypto from 'crypto';
import { and, gte } from 'drizzle-orm';
import type {
  AppSettings,
  ApplySourceKey,
  DailyCapUsage,
  NormalizedJobRecord,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { applicationsTable, applyQueueTable, jobsTable } from '../db/schema';

export const ALL_APPLY_SOURCE_KEYS: ApplySourceKey[] = [
  'linkedin',
  'naukri',
  'foundit',
  'instahyre',
  'wellfound',
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'email',
  'fallback',
];

export function classifyJobSourceKey(job: Pick<NormalizedJobRecord, 'source' | 'applyUrl' | 'applyMethod' | 'applyEmail'>): ApplySourceKey {
  const urlLower = (job.applyUrl || '').toLowerCase();
  const sourceLower = (job.source || '').toLowerCase();

  if (job.applyMethod === 'email' || job.applyEmail?.includes('@') || urlLower.startsWith('mailto:')) {
    return 'email';
  }
  if (urlLower.includes('linkedin.com') || sourceLower.includes('linkedin')) return 'linkedin';
  if (urlLower.includes('naukri.com') || sourceLower.includes('naukri')) return 'naukri';
  if (urlLower.includes('foundit.') || sourceLower.includes('foundit')) return 'foundit';
  if (urlLower.includes('instahyre.com') || sourceLower.includes('instahyre')) return 'instahyre';
  if (urlLower.includes('wellfound.com') || urlLower.includes('angel.co') || sourceLower.includes('wellfound')) {
    return 'wellfound';
  }
  if (urlLower.includes('greenhouse.io') || sourceLower.includes('greenhouse')) return 'greenhouse';
  if (urlLower.includes('lever.co') || sourceLower.includes('lever')) return 'lever';
  if (urlLower.includes('ashbyhq.com') || sourceLower.includes('ashby')) return 'ashby';
  if (urlLower.includes('workable.com') || sourceLower.includes('workable')) return 'workable';
  return 'fallback';
}

export interface CompanyRoleKeyOptions {
  location?: string | null;
  externalId?: string | null;
  applyUrl?: string | null;
}

export function normalizeDedupeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractApplyUrlPath(rawUrl: string | null | undefined): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  if (/^mailto:/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    return `${host}${pathname}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * AA-007: Deterministic dedupe key preserving full role qualifiers (commas/dashes/parentheses),
 * location, and externalId/applyUrlPath so distinct roles at the same company
 * (e.g. "Backend Engineer" vs "Backend Engineer, Payments", or different cities) never collide.
 */
export function normalizeCompanyRoleKey(
  company: string,
  title: string,
  options?: CompanyRoleKeyOptions
): string {
  const normalizedCompany = normalizeDedupeText(company);
  const normalizedTitleFull = normalizeDedupeText(title);
  const normalizedLocation = normalizeDedupeText(options?.location);
  const externalId = (options?.externalId ?? '').trim().toLowerCase();
  const applyUrlPath = extractApplyUrlPath(options?.applyUrl);
  const identityToken = externalId || applyUrlPath;

  const rawKey = `${normalizedCompany}|${normalizedTitleFull}|${normalizedLocation}|${identityToken}`;
  return crypto.createHash('sha1').update(rawKey).digest('hex');
}

/**
 * Computes character 3-gram cosine similarity in [0, 1] between two normalized role titles.
 */
export function computeTitleCosineSimilarity(titleA: string, titleB: string): number {
  const a = normalizeDedupeText(titleA);
  const b = normalizeDedupeText(titleB);
  if (!a || !b) return 0;
  if (a === b) return 1;

  const buildGrams = (text: string): Map<string, number> => {
    const counts = new Map<string, number>();
    const padded = text.length < 3 ? text : text;
    if (padded.length < 3) {
      counts.set(padded, 1);
      return counts;
    }
    for (let i = 0; i <= padded.length - 3; i++) {
      const gram = padded.slice(i, i + 3);
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
    return counts;
  };

  const vecA = buildGrams(a);
  const vecB = buildGrams(b);

  let dot = 0;
  let magA = 0;
  let magB = 0;

  for (const [gram, countA] of vecA) {
    magA += countA * countA;
    const countB = vecB.get(gram);
    if (countB) dot += countA * countB;
  }
  for (const countB of vecB.values()) {
    magB += countB * countB;
  }

  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function isWithinWorkingHours(now: Date, settings: AppSettings): boolean {
  if (!settings.applyWorkHoursEnabled) return true;
  const hour = now.getHours();
  const start = settings.applyWorkHoursStart;
  const end = settings.applyWorkHoursEnd;
  if (start === end) return true;
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Overnight wrap if configured
  return hour >= start || hour < end;
}

export function computeRandomDelayMs(
  minSec: number,
  maxSec: number,
  randomFn: () => number = Math.random
): number {
  const low = Math.max(0, Math.min(minSec, maxSec));
  const high = Math.max(low, Math.max(minSec, maxSec));
  const r = Math.min(1, Math.max(0, randomFn()));
  return Math.round((low + r * (high - low)) * 1000);
}

const CHALLENGE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'CAPTCHA verification',
    regex:
      /\b(please\s+solve\s+(?:the\s+)?(?:re)?captcha|complete\s+(?:the\s+)?(?:re)?captcha|verify\s+(?:that\s+)?you\s+are\s+(?:a\s+)?human|i\s+am\s+not\s+a\s+robot|are\s+you\s+a\s+robot|captcha\s+challenge|hcaptcha\s+challenge|cloudflare\s+turnstile|solve\s+the\s+puzzle)\b/i,
  },
  {
    label: 'Cloudflare security check',
    regex: /\b(checking your browser|cloudflare.*challenge|attention required.*cloudflare|just a moment\.\.\.)\b/i,
  },
  {
    label: 'OTP / 2FA verification',
    regex: /\b(enter\s+(?:the\s+)?(?:\d+-digit\s+)?otp|one[- ]time\s+password|two[- ]factor|2fa|verification code sent)\b/i,
  },
  {
    label: 'Login challenge',
    regex: /\b(unusual activity|security verification|verify your identity|sign in to continue|please log in to apply|log in to apply)\b/i,
  },
];

const PASSIVE_RECAPTCHA_FOOTER_RE =
  /(?:this\s+site\s+is\s+)?protected\s+by\s+(?:re)?captcha(?:\s+enterprise)?(?:\s+and\s+the\s+google\s+privacy\s+policy\s+and\s+terms\s+of\s+service\s+apply)?\.?/gi;

export function detectChallengeOrCaptcha(textOrHtml: string): string | null {
  if (!textOrHtml) return null;
  const cleaned = textOrHtml
    .replace(PASSIVE_RECAPTCHA_FOOTER_RE, ' ')
    .replace(/\brecaptcha\s*[-–|]\s*privacy\s*[-–|]\s*terms\b/gi, ' ');
  for (const pat of CHALLENGE_PATTERNS) {
    if (pat.regex.test(cleaned)) {
      return pat.label;
    }
  }
  // Catch standalone explicit "captcha" prompts only when not a passive badge/footer
  if (/\b(?:captcha|hcaptcha|turnstile)\b/i.test(cleaned) && !/\bprivacy\s+policy\b/i.test(cleaned)) {
    return 'CAPTCHA verification';
  }
  return null;
}

export function countDailyPlatformApplies(db: AutoApplyDb, now = new Date()): Map<ApplySourceKey, number> {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const sinceIso = startOfDay.toISOString();

  const rows = db
    .select()
    .from(applyQueueTable)
    .where(and(gte(applyQueueTable.completedAt, sinceIso)))
    .all();

  const counts = new Map<ApplySourceKey, number>();
  for (const key of ALL_APPLY_SOURCE_KEYS) {
    counts.set(key, 0);
  }

  for (const row of rows) {
    if (row.status === 'succeeded' && row.dryRun === 0) {
      const k = (ALL_APPLY_SOURCE_KEYS.includes(row.sourceKey as ApplySourceKey)
        ? row.sourceKey
        : 'fallback') as ApplySourceKey;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return counts;
}

export function getDailyCapUsageList(db: AutoApplyDb, settings: AppSettings, now = new Date()): DailyCapUsage[] {
  const counts = countDailyPlatformApplies(db, now);
  return ALL_APPLY_SOURCE_KEYS.map((sourceKey) => ({
    sourceKey,
    usedToday: counts.get(sourceKey) ?? 0,
    cap: settings.applyDailyCaps[sourceKey] ?? 20,
  }));
}

export interface DuplicateCheckContext {
  company?: string;
  title?: string;
  location?: string | null;
  externalId?: string | null;
  applyUrl?: string | null;
  allowSimilarRoles?: boolean;
  now?: Date;
}

export interface DuplicateCheckResult {
  duplicate: boolean;
  reason?: string;
  softWarning?: string;
  similarRoleSimilarity?: number;
}

const SOFT_SIMILARITY_THRESHOLD = 0.92;
const SOFT_SIMILARITY_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export function hasDuplicateCompanyRoleApplication(
  db: AutoApplyDb,
  companyRoleKey: string,
  excludeQueueId?: number,
  context?: DuplicateCheckContext
): DuplicateCheckResult {
  const now = context?.now ?? new Date();
  const allowSimilarRoles = context?.allowSimilarRoles ?? true;
  const candidateCompanyNorm = context?.company ? normalizeDedupeText(context.company) : '';
  const candidateTitleNorm = context?.title ? normalizeDedupeText(context.title) : '';
  const candidateLocationNorm = context?.location ? normalizeDedupeText(context.location) : '';
  const candidateUrlPath = extractApplyUrlPath(context?.applyUrl);

  const queueRows = db.select().from(applyQueueTable).all();
  const jobRows = db.select().from(jobsTable).all();
  const jobMap = new Map(jobRows.map((j) => [j.id, j]));

  const isSamePostingByFields = (existingJob: typeof jobsTable.$inferSelect): boolean => {
    if (!candidateCompanyNorm || !candidateTitleNorm) return false;
    if (normalizeDedupeText(existingJob.company) !== candidateCompanyNorm) return false;
    if (normalizeDedupeText(existingJob.title) !== candidateTitleNorm) return false;
    if (normalizeDedupeText(existingJob.location) !== candidateLocationNorm) return false;
    const existingUrlPath = extractApplyUrlPath(existingJob.applyUrl || existingJob.url);
    if (candidateUrlPath && existingUrlPath && candidateUrlPath === existingUrlPath) {
      return true;
    }
    return false;
  };

  let softWarning: string | undefined;
  let similarRoleSimilarity: number | undefined;

  const inspectSoftSimilarity = (
    existingJob: typeof jobsTable.$inferSelect,
    appliedAtIso: string | null | undefined
  ) => {
    if (!candidateCompanyNorm || !candidateTitleNorm) return;
    if (normalizeDedupeText(existingJob.company) !== candidateCompanyNorm) return;
    const appliedTs = appliedAtIso ? Date.parse(appliedAtIso) : NaN;
    if (Number.isFinite(appliedTs) && now.getTime() - appliedTs > SOFT_SIMILARITY_WINDOW_MS) {
      return;
    }
    const sim = computeTitleCosineSimilarity(candidateTitleNorm, existingJob.title);
    if (sim >= SOFT_SIMILARITY_THRESHOLD) {
      if (similarRoleSimilarity === undefined || sim > similarRoleSimilarity) {
        similarRoleSimilarity = Number(sim.toFixed(4));
        softWarning = `Similar role warning: "${existingJob.title}" at ${existingJob.company} was applied to within the last 14 days (similarity ${(sim * 100).toFixed(0)}%).`;
      }
    }
  };

  for (const row of queueRows) {
    if (excludeQueueId !== undefined && row.id === excludeQueueId) continue;
    const isActiveOrDone =
      row.status === 'succeeded' ||
      row.status === 'running' ||
      row.status === 'review_pending' ||
      row.status === 'needs_human';
    if (!isActiveOrDone) continue;

    const existingJob = jobMap.get(row.jobId);
    if (row.companyRoleKey === companyRoleKey || (existingJob && isSamePostingByFields(existingJob))) {
      return {
        duplicate: true,
        reason: `Duplicate company+role guard: an active or completed application (${row.status}) already exists for ${existingJob ? `${existingJob.company} — ${existingJob.title}` : companyRoleKey}`,
      };
    }

    if (existingJob) {
      inspectSoftSimilarity(existingJob, row.completedAt ?? row.updatedAt ?? row.createdAt);
    }
  }

  const appRows = db.select().from(applicationsTable).all();

  for (const app of appRows) {
    if (
      app.status === 'submitted' ||
      app.status === 'interview' ||
      app.status === 'offer'
    ) {
      const job = jobMap.get(app.jobId);
      if (!job) continue;

      const existingFullKey = normalizeCompanyRoleKey(job.company, job.title, {
        location: job.location,
        externalId: job.externalId,
        applyUrl: job.applyUrl || job.url,
      });
      const existingBasicKey = normalizeCompanyRoleKey(job.company, job.title);

      const exactKeyMatch =
        existingFullKey === companyRoleKey ||
        (!context && existingBasicKey === companyRoleKey) ||
        isSamePostingByFields(job);

      if (exactKeyMatch) {
        return {
          duplicate: true,
          reason: `Duplicate company+role guard: already ${app.status} for ${job.company} — ${job.title}`,
        };
      }

      inspectSoftSimilarity(job, app.submittedAt ?? app.updatedAt);
    }
  }

  if (softWarning && !allowSimilarRoles) {
    return {
      duplicate: true,
      reason: softWarning,
      softWarning,
      similarRoleSimilarity,
    };
  }

  return {
    duplicate: false,
    softWarning,
    similarRoleSimilarity,
  };
}
