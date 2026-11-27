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

export function normalizeCompanyRoleKey(company: string, title: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, '-');
  return `${clean(company)}::${clean(title)}`;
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

export function hasDuplicateCompanyRoleApplication(
  db: AutoApplyDb,
  companyRoleKey: string,
  excludeQueueId?: number
): { duplicate: boolean; reason?: string } {
  const queueRows = db.select().from(applyQueueTable).all();
  for (const row of queueRows) {
    if (excludeQueueId !== undefined && row.id === excludeQueueId) continue;
    if (
      row.companyRoleKey === companyRoleKey &&
      (row.status === 'succeeded' ||
        row.status === 'running' ||
        row.status === 'review_pending' ||
        row.status === 'needs_human')
    ) {
      return {
        duplicate: true,
        reason: `Duplicate company+role guard: an active or completed application (${row.status}) already exists for ${companyRoleKey}`,
      };
    }
  }

  const appRows = db.select().from(applicationsTable).all();
  const jobRows = db.select().from(jobsTable).all();
  const jobMap = new Map(jobRows.map((j) => [j.id, j]));

  for (const app of appRows) {
    if (
      app.status === 'submitted' ||
      app.status === 'interview' ||
      app.status === 'offer'
    ) {
      const job = jobMap.get(app.jobId);
      if (job && normalizeCompanyRoleKey(job.company, job.title) === companyRoleKey) {
        return {
          duplicate: true,
          reason: `Duplicate company+role guard: already ${app.status} for ${job.company} — ${job.title}`,
        };
      }
    }
  }

  return { duplicate: false };
}
