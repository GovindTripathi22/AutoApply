import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeTitleCosineSimilarity,
  hasDuplicateCompanyRoleApplication,
  normalizeCompanyRoleKey,
} from '../apply/safetyRails';
import { applicationsTable, jobsTable } from '../db/schema';
import { createCoreRuntime } from '../runtime';

const tempDirs: string[] = [];

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa007-dedupe-'));
  tempDirs.push(dir);

  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'aa007.db'),
    logPath: path.join(dir, 'aa007.log'),
    startScheduler: false,
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: 'linux',
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  const seedAppliedJob = (params: {
    externalId: string;
    company: string;
    title: string;
    location: string;
    applyUrl: string;
    submittedAt?: string;
  }) => {
    const nowIso = params.submittedAt ?? new Date().toISOString();
    const job = runtime.dbCtx.db
      .insert(jobsTable)
      .values({
        externalId: params.externalId,
        source: 'greenhouse',
        title: params.title,
        company: params.company,
        location: params.location,
        remoteType: 'remote',
        url: params.applyUrl,
        applyUrl: params.applyUrl,
        applyMethod: 'external_form',
        applyEmail: '',
        description: 'Build reliable distributed services.',
        matchScore: 90,
        status: 'applied',
        hardFilterPassed: 1,
        discoveredAt: nowIso,
        rawJson: JSON.stringify({}),
      })
      .returning()
      .get();

    runtime.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: job.id,
        status: 'submitted',
        submittedAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    return job;
  };

  return { runtime, seedAppliedJob };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AA-007: Correct duplicate detection', () => {
  it('backend_engineer_and_backend_engineer_payments_are_distinct', async () => {
    const { runtime, seedAppliedJob } = createFixture();
    try {
      seedAppliedJob({
        externalId: 'acme-be-1',
        company: 'Acme Corp',
        title: 'Backend Engineer',
        location: 'San Francisco, CA',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1001',
      });

      const key1 = normalizeCompanyRoleKey('Acme Corp', 'Backend Engineer', {
        location: 'San Francisco, CA',
        externalId: 'acme-be-1',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1001',
      });
      const key2 = normalizeCompanyRoleKey('Acme Corp', 'Backend Engineer, Payments', {
        location: 'San Francisco, CA',
        externalId: 'acme-be-payments-2',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1002',
      });

      expect(key1).not.toBe(key2);

      const dupCheck = hasDuplicateCompanyRoleApplication(runtime.dbCtx.db, key2, undefined, {
        company: 'Acme Corp',
        title: 'Backend Engineer, Payments',
        location: 'San Francisco, CA',
        externalId: 'acme-be-payments-2',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/1002',
        allowSimilarRoles: true,
      });

      expect(dupCheck.duplicate).toBe(false);
    } finally {
      await runtime.shutdown();
    }
  });

  it('same_role_same_url_is_duplicate', async () => {
    const { runtime, seedAppliedJob } = createFixture();
    try {
      const url = 'https://boards.greenhouse.io/acme/jobs/2001';
      seedAppliedJob({
        externalId: 'acme-2001',
        company: 'Acme Corp',
        title: 'Backend Engineer, Payments',
        location: 'San Francisco, CA',
        applyUrl: url,
      });

      // Exact same role + URL (even if scraped with a different externalId or tracking params)
      const dupUrlWithTracking = `${url}?utm_source=linkedin`;
      const candidateKey = normalizeCompanyRoleKey('Acme Corp', 'Backend Engineer, Payments', {
        location: 'San Francisco, CA',
        externalId: 'scraper-alt-2001',
        applyUrl: dupUrlWithTracking,
      });

      const dupCheck = hasDuplicateCompanyRoleApplication(runtime.dbCtx.db, candidateKey, undefined, {
        company: 'Acme Corp',
        title: 'Backend Engineer, Payments',
        location: 'San Francisco, CA',
        externalId: 'scraper-alt-2001',
        applyUrl: dupUrlWithTracking,
        allowSimilarRoles: true,
      });

      expect(dupCheck.duplicate).toBe(true);
      expect(dupCheck.reason).toMatch(/duplicate/i);
    } finally {
      await runtime.shutdown();
    }
  });

  it('same_title_different_city_is_distinct', async () => {
    const { runtime, seedAppliedJob } = createFixture();
    try {
      seedAppliedJob({
        externalId: 'acme-sf-3001',
        company: 'Acme Corp',
        title: 'Staff Backend Engineer',
        location: 'San Francisco, CA',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/3001',
      });

      const sfKey = normalizeCompanyRoleKey('Acme Corp', 'Staff Backend Engineer', {
        location: 'San Francisco, CA',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/3001',
      });
      const nycKey = normalizeCompanyRoleKey('Acme Corp', 'Staff Backend Engineer', {
        location: 'New York, NY',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/3002',
      });

      expect(sfKey).not.toBe(nycKey);

      const dupCheck = hasDuplicateCompanyRoleApplication(runtime.dbCtx.db, nycKey, undefined, {
        company: 'Acme Corp',
        title: 'Staff Backend Engineer',
        location: 'New York, NY',
        externalId: 'acme-nyc-3002',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/3002',
        allowSimilarRoles: true,
      });

      expect(dupCheck.duplicate).toBe(false);
    } finally {
      await runtime.shutdown();
    }
  });

  it('soft_similarity_warns_but_does_not_block', async () => {
    const { runtime, seedAppliedJob } = createFixture();
    try {
      const now = new Date('2026-04-10T12:00:00.000Z');
      const threeDaysAgo = new Date(now.getTime() - 3 * 86_400_000).toISOString();

      seedAppliedJob({
        externalId: 'acme-sim-1',
        company: 'Acme Corp',
        title: 'Senior Backend Software Engineer',
        location: 'San Francisco, CA',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/4001',
        submittedAt: threeDaysAgo,
      });

      const titleB = 'Senior Backend Software Engineer II';
      expect(computeTitleCosineSimilarity('Senior Backend Software Engineer', titleB)).toBeGreaterThanOrEqual(
        0.92
      );

      const keyB = normalizeCompanyRoleKey('Acme Corp', titleB, {
        location: 'San Francisco, CA',
        externalId: 'acme-sim-2',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/4002',
      });

      // Default setting allowSimilarRoles === true warns without blocking
      expect(runtime.settingsStore.getSettings().allowSimilarRoles).toBe(true);

      const softResult = hasDuplicateCompanyRoleApplication(runtime.dbCtx.db, keyB, undefined, {
        company: 'Acme Corp',
        title: titleB,
        location: 'San Francisco, CA',
        externalId: 'acme-sim-2',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/4002',
        allowSimilarRoles: true,
        now,
      });

      expect(softResult.duplicate).toBe(false);
      expect(softResult.softWarning).toBeTruthy();
      expect(softResult.similarRoleSimilarity).toBeGreaterThanOrEqual(0.92);

      // When user explicitly disables allowSimilarRoles, the same check blocks
      const strictResult = hasDuplicateCompanyRoleApplication(runtime.dbCtx.db, keyB, undefined, {
        company: 'Acme Corp',
        title: titleB,
        location: 'San Francisco, CA',
        externalId: 'acme-sim-2',
        applyUrl: 'https://boards.greenhouse.io/acme/jobs/4002',
        allowSimilarRoles: false,
        now,
      });

      expect(strictResult.duplicate).toBe(true);
      expect(strictResult.softWarning).toBeTruthy();
    } finally {
      await runtime.shutdown();
    }
  });
});
