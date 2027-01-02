import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StrategyRouter,
  buildChain,
  createDatabase,
  type StrategyOutcome,
} from '../index';
import { applyAttemptsTable, jobsTable } from '../db/schema';

const tempDirs: string[] = [];

function createTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa003-router-'));
  tempDirs.push(dir);
  const { db, sqlite } = createDatabase(path.join(dir, 'test.db'));
  const nowIso = new Date().toISOString();
  const job = db
    .insert(jobsTable)
    .values({
      externalId: 'aa003-job-1',
      source: 'linkedin_jobs',
      title: 'Senior Full-Stack Engineer',
      company: 'Acme Cloud',
      location: 'Remote',
      remoteType: 'remote',
      url: 'https://www.linkedin.com/jobs/view/123456',
      description: 'TypeScript and Node.js backend systems.',
      status: 'eligible',
      discoveredAt: nowIso,
      applyUrl: 'https://www.linkedin.com/jobs/view/123456',
      applyMethod: 'easy_apply',
      applyEmail: 'careers@acmecloud.io',
      hardFilterPassed: 1,
    })
    .returning()
    .get();
  return { db, sqlite, job };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeOutcome(
  strategyId: string,
  overrides: Partial<StrategyOutcome>
): StrategyOutcome {
  return {
    strategyId,
    status: 'retryable',
    reason: null,
    terminal: false,
    confirmation: null,
    fieldsFound: 3,
    fieldsFilled: 2,
    fieldsFailed: [],
    answers: [],
    screenshotIds: [],
    durationMs: 120,
    ...overrides,
  };
}

describe('AA-003: Strategy router with ordered fallback', () => {
  it('router_falls_back_to_external_form_on_no_visible_form', async () => {
    const { db, sqlite, job } = createTestDb();
    try {
      const chain = buildChain(
        {
          source: job.source,
          applyUrl: job.applyUrl,
          applyMethod: 'easy_apply',
          applyEmail: job.applyEmail,
        },
        { sourceKey: 'linkedin', mailConfigured: true }
      );
      expect(chain).toEqual(['board_easy_apply', 'external_form', 'email']);

      const router = new StrategyRouter({ db });
      const tried: string[] = [];
      const createdContexts: number[] = [];
      const closedContexts: number[] = [];
      let ctxSeq = 0;

      const result = await router.execute({
        job: {
          id: job.id,
          source: job.source,
          applyUrl: job.applyUrl,
          applyMethod: 'easy_apply',
          applyEmail: job.applyEmail,
        },
        sourceKey: 'linkedin',
        mailConfigured: true,
        createContextFn: async () => {
          ctxSeq += 1;
          createdContexts.push(ctxSeq);
          return ctxSeq;
        },
        closeContextFn: async (token) => {
          closedContexts.push(Number(token));
        },
        executeStrategy: async (strategyId) => {
          tried.push(String(strategyId));
          if (strategyId === 'board_easy_apply') {
            return makeOutcome('board_easy_apply', {
              status: 'retryable',
              reason: 'no_visible_form',
              terminal: false,
            });
          }
          if (strategyId === 'external_form') {
            return makeOutcome('external_form', {
              status: 'applied',
              reason: null,
              terminal: true,
              confirmation: {
                type: 'dom_confirmation',
                detail: 'Application submitted successfully',
                confirmedAt: new Date().toISOString(),
              },
            });
          }
          throw new Error('Should not reach email after external_form succeeds');
        },
      });

      expect(tried).toEqual(['board_easy_apply', 'external_form']);
      expect(result.finalOutcome.status).toBe('applied');
      expect(result.finalOutcome.strategyId).toBe('external_form');
      expect(createdContexts).toEqual([1, 2]);
      expect(closedContexts).toEqual([1, 2]);
    } finally {
      sqlite.close();
    }
  });

  it('router_stops_on_captcha_terminal', async () => {
    const { db, sqlite, job } = createTestDb();
    try {
      const router = new StrategyRouter({ db });
      const tried: string[] = [];

      const result = await router.execute({
        job: {
          id: job.id,
          source: job.source,
          applyUrl: job.applyUrl,
          applyMethod: 'easy_apply',
          applyEmail: job.applyEmail,
        },
        sourceKey: 'linkedin',
        mailConfigured: true,
        executeStrategy: async (strategyId) => {
          tried.push(String(strategyId));
          return makeOutcome(String(strategyId), {
            status: 'blocked',
            reason: 'captcha',
            terminal: true,
          });
        },
      });

      expect(tried).toEqual(['board_easy_apply']);
      expect(result.finalOutcome.status).toBe('blocked');
      expect(result.finalOutcome.reason).toBe('captcha');
      expect(result.finalOutcome.terminal).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it('router_respects_three_attempt_cap', async () => {
    const { db, sqlite, job } = createTestDb();
    try {
      const router = new StrategyRouter({ db, maxAttempts: 3 });
      const tried: string[] = [];

      const result = await router.execute({
        job: {
          id: job.id,
          source: job.source,
          applyUrl: job.applyUrl,
          applyMethod: 'external_form',
          applyEmail: job.applyEmail,
        },
        mailConfigured: true,
        chainOverride: [
          'ats_hosted_form',
          'external_form',
          'board_easy_apply',
          'email',
          'fallback_assisted',
        ],
        executeStrategy: async (strategyId) => {
          tried.push(String(strategyId));
          return makeOutcome(String(strategyId), {
            status: 'retryable',
            reason: 'submit_button_not_found',
            terminal: false,
          });
        },
      });

      expect(tried).toHaveLength(3);
      expect(tried).toEqual(['ats_hosted_form', 'external_form', 'board_easy_apply']);
      expect(result.attempts).toHaveLength(3);
    } finally {
      sqlite.close();
    }
  });

  it('router_records_one_attempt_row_per_try', async () => {
    const { db, sqlite, job } = createTestDb();
    try {
      const router = new StrategyRouter({ db });

      await router.execute({
        job: {
          id: job.id,
          source: job.source,
          applyUrl: job.applyUrl,
          applyMethod: 'easy_apply',
          applyEmail: job.applyEmail,
        },
        sourceKey: 'linkedin',
        mailConfigured: true,
        executeStrategy: async (strategyId) => {
          if (strategyId === 'board_easy_apply') {
            return makeOutcome('board_easy_apply', {
              status: 'retryable',
              reason: 'no_visible_form',
              terminal: false,
              fieldsFound: 0,
              fieldsFilled: 0,
            });
          }
          if (strategyId === 'external_form') {
            return makeOutcome('external_form', {
              status: 'retryable',
              reason: 'submit_button_not_found',
              terminal: false,
              fieldsFound: 5,
              fieldsFilled: 4,
              fieldsFailed: ['Submit'],
            });
          }
          return makeOutcome('email', {
            status: 'applied',
            reason: null,
            terminal: true,
            fieldsFound: 3,
            fieldsFilled: 3,
            confirmation: {
              type: 'email_message_id',
              detail: '<msg-123@acmecloud.io>',
              confirmedAt: new Date().toISOString(),
            },
          });
        },
      });

      const rows = db
        .select()
        .from(applyAttemptsTable)
        .where(eq(applyAttemptsTable.jobId, job.id))
        .all();

      expect(rows).toHaveLength(3);
      expect(rows.map((r) => ({ attemptNo: r.attemptNo, strategy: r.strategy, status: r.status, reason: r.reason }))).toEqual([
        { attemptNo: 1, strategy: 'board_easy_apply', status: 'retryable', reason: 'no_visible_form' },
        { attemptNo: 2, strategy: 'external_form', status: 'retryable', reason: 'submit_button_not_found' },
        { attemptNo: 3, strategy: 'email', status: 'applied', reason: null },
      ]);
      expect(JSON.parse(rows[1].fieldsFailedJson)).toEqual(['Submit']);
      expect(JSON.parse(rows[2].confirmationJson ?? '{}').type).toBe('email_message_id');
    } finally {
      sqlite.close();
    }
  });

  it('router_does_not_fallback_after_success', async () => {
    const { db, sqlite, job } = createTestDb();
    try {
      const router = new StrategyRouter({ db });
      const tried: string[] = [];

      const result = await router.execute({
        job: {
          id: job.id,
          source: 'greenhouse',
          applyUrl: 'https://boards.greenhouse.io/acme/jobs/123',
          applyMethod: 'external_form',
          applyEmail: 'careers@acmecloud.io',
        },
        sourceKey: 'greenhouse',
        mailConfigured: true,
        executeStrategy: async (strategyId) => {
          tried.push(String(strategyId));
          return makeOutcome(String(strategyId), {
            status: 'applied',
            reason: null,
            terminal: false, // Even if caller forgot terminal:true, applied MUST stop fallback
            confirmation: {
              type: 'url_change',
              detail: 'https://boards.greenhouse.io/acme/jobs/123/confirmation',
              confirmedAt: new Date().toISOString(),
            },
          });
        },
      });

      expect(tried).toEqual(['ats_hosted_form']);
      expect(result.attempts).toHaveLength(1);
      expect(result.finalOutcome.status).toBe('applied');
    } finally {
      sqlite.close();
    }
  });
});
