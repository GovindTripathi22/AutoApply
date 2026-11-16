import { and, desc, eq, gte } from 'drizzle-orm';
import type { AuditActionType, AuditLogRecord, RateLimitDecision } from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { auditLogsTable } from '../db/schema';
import type { StructuredLogger } from '../logger';

export interface RateLimitConfig {
  maxPerMinute: number;
  maxPerDay: number;
}

export class AuditAndRateLimiter {
  private readonly db: AutoApplyDb;
  private readonly logger?: StructuredLogger;

  constructor(options: { db: AutoApplyDb; logger?: StructuredLogger }) {
    this.db = options.db;
    this.logger = options.logger;
  }

  recordAudit(entry: {
    actionType: AuditActionType | string;
    target: string;
    status: 'allowed' | 'rate_limited' | 'succeeded' | 'failed';
    details?: Record<string, unknown> | string;
    now?: Date;
  }): AuditLogRecord {
    const createdAt = (entry.now ?? new Date()).toISOString();
    const details =
      entry.details === undefined
        ? null
        : typeof entry.details === 'string'
          ? entry.details
          : JSON.stringify(entry.details);

    const inserted = this.db
      .insert(auditLogsTable)
      .values({
        actionType: entry.actionType,
        target: entry.target,
        status: entry.status,
        details,
        createdAt,
      })
      .returning()
      .get();

    return {
      id: inserted.id,
      actionType: inserted.actionType,
      target: inserted.target,
      status: inserted.status as AuditLogRecord['status'],
      details: inserted.details,
      createdAt: inserted.createdAt,
    };
  }

  checkRateLimit(
    actionType: AuditActionType | string,
    config: RateLimitConfig,
    now = new Date()
  ): RateLimitDecision {
    const oneMinuteAgo = new Date(now.getTime() - 60_000).toISOString();
    const oneDayAgo = new Date(now.getTime() - 86_400_000).toISOString();

    const dayRows = this.db
      .select()
      .from(auditLogsTable)
      .where(
        and(
          eq(auditLogsTable.actionType, actionType),
          gte(auditLogsTable.createdAt, oneDayAgo)
        )
      )
      .all()
      .filter((row) => row.status === 'allowed' || row.status === 'succeeded');

    const minuteRows = dayRows.filter((row) => row.createdAt >= oneMinuteAgo);

    const remainingMinute = Math.max(0, config.maxPerMinute - minuteRows.length);
    const remainingDay = Math.max(0, config.maxPerDay - dayRows.length);

    if (minuteRows.length >= config.maxPerMinute) {
      const oldestInMinute = minuteRows
        .map((r) => new Date(r.createdAt).getTime())
        .sort((a, b) => a - b)[0];
      const retryAfterMs = Math.max(1000, oldestInMinute + 60_000 - now.getTime());
      return {
        allowed: false,
        remainingMinute: 0,
        remainingDay,
        retryAfterMs,
        reason: `Per-minute limit (${config.maxPerMinute}/min) reached for ${actionType}`,
      };
    }

    if (dayRows.length >= config.maxPerDay) {
      const oldestInDay = dayRows
        .map((r) => new Date(r.createdAt).getTime())
        .sort((a, b) => a - b)[0];
      const retryAfterMs = Math.max(1000, oldestInDay + 86_400_000 - now.getTime());
      return {
        allowed: false,
        remainingMinute,
        remainingDay: 0,
        retryAfterMs,
        reason: `Daily limit (${config.maxPerDay}/day) reached for ${actionType}`,
      };
    }

    return {
      allowed: true,
      remainingMinute,
      remainingDay,
      retryAfterMs: 0,
    };
  }

  async guardExternalAction<T>(
    params: {
      actionType: AuditActionType;
      target: string;
      limits: RateLimitConfig;
      now?: Date;
    },
    fn: () => Promise<T>
  ): Promise<T> {
    const decision = this.checkRateLimit(params.actionType, params.limits, params.now);
    if (!decision.allowed) {
      this.recordAudit({
        actionType: params.actionType,
        target: params.target,
        status: 'rate_limited',
        details: {
          reason: decision.reason,
          retryAfterMs: decision.retryAfterMs,
        },
        now: params.now,
      });
      this.logger?.warn('rate-limiter', `Blocked ${params.actionType} to ${params.target}`, {
        reason: decision.reason,
        retryAfterMs: decision.retryAfterMs,
      });
      throw new Error(decision.reason ?? 'Rate limit exceeded');
    }

    try {
      const result = await fn();
      this.recordAudit({
        actionType: params.actionType,
        target: params.target,
        status: 'succeeded',
        now: params.now,
      });
      return result;
    } catch (error) {
      this.recordAudit({
        actionType: params.actionType,
        target: params.target,
        status: 'failed',
        details: {
          error: error instanceof Error ? error.message : String(error),
        },
        now: params.now,
      });
      throw error;
    }
  }

  listAuditLogs(limit = 50): AuditLogRecord[] {
    const rows = this.db
      .select()
      .from(auditLogsTable)
      .orderBy(desc(auditLogsTable.id))
      .limit(limit)
      .all();

    return rows.map((row) => ({
      id: row.id,
      actionType: row.actionType,
      target: row.target,
      status: row.status as AuditLogRecord['status'],
      details: row.details,
      createdAt: row.createdAt,
    }));
  }

  countAuditLogs(): number {
    return this.db.select().from(auditLogsTable).all().length;
  }
}
