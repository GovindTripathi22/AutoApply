import { eq } from 'drizzle-orm';
import type { AutoApplyDb } from '../db/client';
import { autopilotStateTable } from '../db/schema';
import type { AuditAndRateLimiter } from '../rateLimiter';

export type DomainPacerCategory = 'ats' | 'linkedin' | 'board' | 'email' | 'unknown';

export interface DomainBucketPolicy {
  category: DomainPacerCategory;
  maxActions: number;
  windowMs: number;
  minGapMs: number;
}

export interface PersistedDomainBucketState {
  timestamps: number[];
  cooldownUntilMs: number;
}

export interface PersistedPacerState {
  version: 1;
  domains: Record<string, PersistedDomainBucketState>;
}

export interface ApplyPacerDecision {
  allowed: boolean;
  domain: string;
  policy: DomainBucketPolicy;
  remainingInWindow: number;
  retryAfterMs: number;
  reason: 'allowed' | 'bucket_exhausted' | 'min_gap' | 'domain_cooldown' | 'browser_busy';
  message: string;
}

const MULTI_PART_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.in',
  'org.in',
  'com.au',
  'co.nz',
  'com.br',
  'co.jp',
  'com.sg',
  'co.il',
]);

const ATS_DOMAINS = new Set([
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
]);

const BOARD_DOMAINS = new Set([
  'naukri.com',
  'foundit.in',
  'instahyre.com',
  'wellfound.com',
  'angel.co',
  'workatastartup.com',
  'ycombinator.com',
]);

export const DOMAIN_BUCKET_POLICIES: Record<DomainPacerCategory, DomainBucketPolicy> = {
  ats: {
    category: 'ats',
    maxActions: 10,
    windowMs: 10 * 60 * 1000,
    minGapMs: 20 * 1000,
  },
  linkedin: {
    category: 'linkedin',
    maxActions: 2,
    windowMs: 5 * 60 * 1000,
    minGapMs: 90 * 1000,
  },
  board: {
    category: 'board',
    maxActions: 6,
    windowMs: 10 * 60 * 1000,
    minGapMs: 45 * 1000,
  },
  email: {
    category: 'email',
    maxActions: 20,
    windowMs: 60 * 60 * 1000,
    minGapMs: 60 * 1000,
  },
  unknown: {
    category: 'unknown',
    maxActions: 5,
    windowMs: 10 * 60 * 1000,
    minGapMs: 30 * 1000,
  },
};

/**
 * Shared in-process browser pacing lock injected into both ApplyEngineService
 * and OutreachSequenceEngine (AA-006) so browser-automated apply and outreach
 * never collide in the same headless Chromium session.
 */
export class SharedBrowserLock {
  private busy = false;
  private owner: string | null = null;
  private nextAllowedAtMs = 0;

  isBusy(): boolean {
    return this.busy;
  }

  getOwner(): string | null {
    return this.owner;
  }

  getNextAllowedAt(): number {
    return this.nextAllowedAtMs;
  }

  setNextAllowedAt(timestampMs: number): void {
    this.nextAllowedAtMs = Math.max(this.nextAllowedAtMs, timestampMs);
  }

  tryAcquire(
    owner: string,
    nowMs = Date.now(),
    options?: { bypassCooldown?: boolean }
  ): { acquired: boolean; reason?: 'busy' | 'cooldown'; retryAfterMs: number; currentOwner: string | null } {
    if (this.busy) {
      return {
        acquired: false,
        reason: 'busy',
        retryAfterMs: 5_000,
        currentOwner: this.owner,
      };
    }
    if (!options?.bypassCooldown && nowMs < this.nextAllowedAtMs) {
      return {
        acquired: false,
        reason: 'cooldown',
        retryAfterMs: Math.max(1000, this.nextAllowedAtMs - nowMs),
        currentOwner: null,
      };
    }
    this.busy = true;
    this.owner = owner;
    return {
      acquired: true,
      retryAfterMs: 0,
      currentOwner: owner,
    };
  }

  release(cooldownMs = 0, nowMs = Date.now()): void {
    this.busy = false;
    this.owner = null;
    if (cooldownMs > 0) {
      this.nextAllowedAtMs = Math.max(this.nextAllowedAtMs, nowMs + cooldownMs);
    }
  }
}

export function extractRegistrableDomain(target: string): string {
  const trimmed = (target || '').trim().toLowerCase();
  if (!trimmed) return 'unknown';
  if (trimmed === 'email' || trimmed === 'smtp' || trimmed.startsWith('mailto:')) {
    return 'email';
  }

  let host = trimmed;
  if (trimmed.includes('://')) {
    try {
      host = new URL(trimmed).hostname.toLowerCase();
    } catch {
      host = trimmed;
    }
  } else {
    host = trimmed.split('/')[0].split(':')[0];
  }

  host = host.replace(/^www\./, '').trim();
  if (!host) return 'unknown';
  if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return host;
  }

  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;

  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function getDomainBucketPolicy(domain: string): DomainBucketPolicy {
  const normalized = extractRegistrableDomain(domain);
  if (normalized === 'email') return DOMAIN_BUCKET_POLICIES.email;
  if (normalized === 'linkedin.com') return DOMAIN_BUCKET_POLICIES.linkedin;
  if (ATS_DOMAINS.has(normalized)) return DOMAIN_BUCKET_POLICIES.ats;
  if (BOARD_DOMAINS.has(normalized)) return DOMAIN_BUCKET_POLICIES.board;
  return DOMAIN_BUCKET_POLICIES.unknown;
}

/**
 * AA-006: Per-domain token-bucket pacer with SQLite persistence on autopilot_state,
 * shared browser lock coordination with outreach, and apply_submit audit logging.
 */
export class ApplyPacer {
  private readonly db: AutoApplyDb;
  private readonly rateLimiter?: AuditAndRateLimiter;
  private readonly browserLock: SharedBrowserLock;
  private readonly nowFn: () => Date;
  private state: PersistedPacerState;

  constructor(options: {
    db: AutoApplyDb;
    rateLimiter?: AuditAndRateLimiter;
    browserLock?: SharedBrowserLock;
    nowFn?: () => Date;
  }) {
    this.db = options.db;
    this.rateLimiter = options.rateLimiter;
    this.browserLock = options.browserLock ?? new SharedBrowserLock();
    this.nowFn = options.nowFn ?? (() => new Date());
    this.state = this.loadState();
  }

  getBrowserLock(): SharedBrowserLock {
    return this.browserLock;
  }

  private loadState(): PersistedPacerState {
    try {
      const row = this.db
        .select({ pacerStateJson: autopilotStateTable.pacerStateJson })
        .from(autopilotStateTable)
        .where(eq(autopilotStateTable.id, 1))
        .get();
      if (row?.pacerStateJson) {
        const parsed = JSON.parse(row.pacerStateJson) as PersistedPacerState;
        if (parsed && parsed.domains && typeof parsed.domains === 'object') {
          return {
            version: 1,
            domains: parsed.domains,
          };
        }
      }
    } catch {
      // Fallback to clean state if table/column not initialized yet
    }
    return { version: 1, domains: {} };
  }

  private persistState(now: Date): void {
    const serialized = JSON.stringify(this.state);
    const nowIso = now.toISOString();
    const existing = this.db
      .select({ id: autopilotStateTable.id })
      .from(autopilotStateTable)
      .where(eq(autopilotStateTable.id, 1))
      .get();

    if (existing) {
      this.db
        .update(autopilotStateTable)
        .set({
          pacerStateJson: serialized,
          updatedAt: nowIso,
        })
        .where(eq(autopilotStateTable.id, 1))
        .run();
    } else {
      this.db
        .insert(autopilotStateTable)
        .values({
          id: 1,
          status: 'idle',
          pacerStateJson: serialized,
          updatedAt: nowIso,
        })
        .run();
    }
  }

  private getBucket(domain: string, nowMs: number, windowMs: number): PersistedDomainBucketState {
    const existing = this.state.domains[domain] ?? { timestamps: [], cooldownUntilMs: 0 };
    const cutoff = nowMs - windowMs;
    const pruned = existing.timestamps.filter((ts) => ts > cutoff).sort((a, b) => a - b);
    const updated: PersistedDomainBucketState = {
      timestamps: pruned,
      cooldownUntilMs: existing.cooldownUntilMs > nowMs ? existing.cooldownUntilMs : 0,
    };
    this.state.domains[domain] = updated;
    return updated;
  }

  check(
    target: string,
    now = this.nowFn(),
    options?: { isBrowserAction?: boolean; ignoreMinGap?: boolean }
  ): ApplyPacerDecision {
    const nowMs = now.getTime();
    const domain = extractRegistrableDomain(target);
    const policy = getDomainBucketPolicy(domain);
    const bucket = this.getBucket(domain, nowMs, policy.windowMs);

    if (options?.isBrowserAction && this.browserLock.isBusy()) {
      return {
        allowed: false,
        domain,
        policy,
        remainingInWindow: Math.max(0, policy.maxActions - bucket.timestamps.length),
        retryAfterMs: 5_000,
        reason: 'browser_busy',
        message: `Shared browser lock is currently held by ${this.browserLock.getOwner() ?? 'another task'}.`,
      };
    }

    if (bucket.cooldownUntilMs > nowMs) {
      const retryAfterMs = Math.max(1000, bucket.cooldownUntilMs - nowMs);
      return {
        allowed: false,
        domain,
        policy,
        remainingInWindow: Math.max(0, policy.maxActions - bucket.timestamps.length),
        retryAfterMs,
        reason: 'domain_cooldown',
        message: `Domain ${domain} is in cooldown for ${Math.ceil(retryAfterMs / 1000)}s.`,
      };
    }

    if (bucket.timestamps.length >= policy.maxActions) {
      const oldest = bucket.timestamps[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldest + policy.windowMs - nowMs);
      return {
        allowed: false,
        domain,
        policy,
        remainingInWindow: 0,
        retryAfterMs,
        reason: 'bucket_exhausted',
        message: `Per-domain pacer budget (${policy.maxActions}/${Math.round(policy.windowMs / 60000)}m) exhausted for ${domain}; retry in ${Math.ceil(retryAfterMs / 1000)}s.`,
      };
    }

    if (!options?.ignoreMinGap && bucket.timestamps.length > 0) {
      const latest = bucket.timestamps[bucket.timestamps.length - 1];
      const elapsed = nowMs - latest;
      if (elapsed < policy.minGapMs) {
        const retryAfterMs = Math.max(1000, policy.minGapMs - elapsed);
        return {
          allowed: false,
          domain,
          policy,
          remainingInWindow: Math.max(0, policy.maxActions - bucket.timestamps.length),
          retryAfterMs,
          reason: 'min_gap',
          message: `Minimum per-domain gap (${Math.round(policy.minGapMs / 1000)}s) active for ${domain}; retry in ${Math.ceil(retryAfterMs / 1000)}s.`,
        };
      }
    }

    return {
      allowed: true,
      domain,
      policy,
      remainingInWindow: Math.max(0, policy.maxActions - bucket.timestamps.length - 1),
      retryAfterMs: 0,
      reason: 'allowed',
      message: `Allowed for ${domain}.`,
    };
  }

  consume(
    target: string,
    now = this.nowFn(),
    options?: { isBrowserAction?: boolean; ignoreMinGap?: boolean }
  ): ApplyPacerDecision {
    const decision = this.check(target, now, options);

    if (decision.allowed) {
      const bucket = this.getBucket(decision.domain, now.getTime(), decision.policy.windowMs);
      bucket.timestamps.push(now.getTime());
      this.persistState(now);
    }

    this.rateLimiter?.recordAudit({
      actionType: 'apply_submit',
      target: decision.domain,
      status: decision.allowed ? 'allowed' : 'rate_limited',
      details: {
        category: decision.policy.category,
        reason: decision.reason,
        retryAfterMs: decision.retryAfterMs,
        remainingInWindow: decision.remainingInWindow,
      },
      now,
    });

    return decision;
  }

  isDomainInCooldown(target: string, now = this.nowFn()): boolean {
    const decision = this.check(target, now, { isBrowserAction: false, ignoreMinGap: true });
    return !decision.allowed && (decision.reason === 'bucket_exhausted' || decision.reason === 'domain_cooldown');
  }

  recordCooldown(target: string, durationMs: number, now = this.nowFn()): void {
    const domain = extractRegistrableDomain(target);
    const policy = getDomainBucketPolicy(domain);
    const bucket = this.getBucket(domain, now.getTime(), policy.windowMs);
    bucket.cooldownUntilMs = Math.max(bucket.cooldownUntilMs, now.getTime() + durationMs);
    this.persistState(now);
  }
}
