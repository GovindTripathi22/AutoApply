import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@autoapply/shared';
import { createCoreRuntime } from '../runtime';
import { dispatchIpc } from '../ipcHandler';
import { cosineSimilarity } from '../embeddings';
import { DiscoveryScheduler } from '../discovery/scheduler';
import { StructuredLogger } from '../logger';
import { embeddingsTable, settingsTable } from '../db/schema';

function makeRuntime(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const runtime = createCoreRuntime({
    dbPath: path.join(dir, 'test.sqlite'),
    logPath: path.join(dir, 'test.log'),
    documentsRootDir: path.join(dir, 'documents'),
    screenshotsRootDir: path.join(dir, 'screenshots'),
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: process.platform,
      arch: process.arch,
      version: '0.1.0',
      dataDir: dir,
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });
  return {
    dir,
    runtime,
    cleanup: async () => {
      await runtime.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Phase 5: Data Layer Correctness & Performance', () => {
  it('repairs only invalid settings keys while preserving valid persisted keys', async () => {
    const ctx = makeRuntime('autoapply-p5-settings-');
    try {
      // Persist valid customizations
      ctx.runtime.settingsStore.updateSettings({
        theme: 'dark',
        matchEligibilityThreshold: 82,
        fastPollMinutes: 8,
      });

      // Corrupt a single key directly in SQLite
      const now = new Date().toISOString();
      ctx.runtime.dbCtx.db
        .insert(settingsTable)
        .values({
          key: 'matchEligibilityThreshold',
          value: JSON.stringify('NOT_A_NUMBER'),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value: JSON.stringify('NOT_A_NUMBER'), updatedAt: now },
        })
        .run();

      const repaired = ctx.runtime.settingsStore.getSettings();
      // Valid keys are preserved!
      expect(repaired.theme).toBe('dark');
      expect(repaired.fastPollMinutes).toBe(8);
      // Only the corrupted key fell back to default!
      expect(repaired.matchEligibilityThreshold).toBe(
        DEFAULT_APP_SETTINGS.matchEligibilityThreshold
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it('writes only changed settings keys transactionally in updateSettings', async () => {
    const ctx = makeRuntime('autoapply-p5-tx-');
    try {
      ctx.runtime.settingsStore.updateSettings({ theme: 'dark' });
      const beforeThemeRow = ctx.runtime.dbCtx.sqlite
        .prepare("SELECT updated_at FROM settings WHERE key = 'theme'")
        .get() as { updated_at: string };

      // Wait a tiny tick so timestamps would differ if re-written
      await new Promise((r) => setTimeout(r, 15));

      ctx.runtime.settingsStore.updateSettings({ fastPollMinutes: 9 });
      const afterThemeRow = ctx.runtime.dbCtx.sqlite
        .prepare("SELECT updated_at FROM settings WHERE key = 'theme'")
        .get() as { updated_at: string };
      const pollRow = ctx.runtime.dbCtx.sqlite
        .prepare("SELECT value FROM settings WHERE key = 'fastPollMinutes'")
        .get() as { value: string };

      // Unchanged key 'theme' was NOT rewritten
      expect(afterThemeRow.updated_at).toBe(beforeThemeRow.updated_at);
      expect(JSON.parse(pollRow.value)).toBe(9);
    } finally {
      await ctx.cleanup();
    }
  });

  it('computes db:stats and setup:getStatus via SQL COUNT(*) and reads live migration version', async () => {
    const ctx = makeRuntime('autoapply-p5-stats-');
    try {
      ctx.runtime.profileVault.saveProfile({
        ...ctx.runtime.profileVault.getProfile(),
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        preferences: {
          ...ctx.runtime.profileVault.getProfile().preferences,
          targetRoles: ['Backend Engineer'],
        },
      });
      await ctx.runtime.profileVault.upsertSkill({
        name: 'TypeScript',
        category: 'Language',
        years: 5,
      });
      await ctx.runtime.discoveryService.createManualJob({
        title: 'Backend Engineer',
        company: 'Analytical Co',
        location: 'Remote',
        remoteFlag: true,
        applyUrl: 'https://example.com/jobs/1',
        description: 'Build TypeScript APIs.',
      });

      const stats = await dispatchIpc(ctx.runtime, 'db:stats');
      expect(stats.jobsCount).toBe(1);
      expect(stats.skillsCount).toBe(1);
      expect(stats.schemaVersion).toBe('0008_auth_and_essentials');

      const setup = await dispatchIpc(ctx.runtime, 'setup:getStatus');
      expect(setup.skillsCount).toBe(1);
      expect(setup.profileComplete).toBe(true);
      expect(setup.readyForAutoApply).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  it('guards cosineSimilarity and mixed-dimension stored embeddings against NaN', async () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2])).toBe(0);
    expect(cosineSimilarity([1, Number.NaN], [1, 2])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);

    const ctx = makeRuntime('autoapply-p5-embed-');
    try {
      const skill = await ctx.runtime.profileVault.upsertSkill({
        name: 'PostgreSQL',
        category: 'Database',
        years: 4,
      });

      // Simulate a vector indexed previously with a different provider & 768 dimensions
      ctx.runtime.dbCtx.db
        .insert(embeddingsTable)
        .values({
          entityType: 'skill',
          entityId: skill.id,
          sourceText: 'PostgreSQL relational database tuning',
          provider: 'gemini',
          model: 'gemini-embedding-2',
          dimensions: 768,
          vectorJson: JSON.stringify(new Array(768).fill(0.05)),
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [embeddingsTable.entityType, embeddingsTable.entityId],
          set: {
            provider: 'gemini',
            model: 'gemini-embedding-2',
            dimensions: 768,
            vectorJson: JSON.stringify(new Array(768).fill(0.05)),
            updatedAt: new Date().toISOString(),
          },
        })
        .run();

      const results = await ctx.runtime.embeddings.search({
        query: 'PostgreSQL database',
        entityType: 'skill',
        limit: 5,
      });
      expect(results.length).toBeGreaterThan(0);
      expect(Number.isFinite(results[0].score)).toBe(true);
      expect(results[0].score).toBeGreaterThan(0);

      const reindex = ctx.runtime.embeddings.getReindexStatus();
      expect(reindex.needsReindex).toBe(true);
      expect(reindex.mismatchedCount).toBe(1);
    } finally {
      await ctx.cleanup();
    }
  });

  it('prevents overlapping DiscoveryScheduler runs for the same tier', async () => {
    const ctx = makeRuntime('autoapply-p5-sched-');
    try {
      let calls = 0;
      let releaseFirst!: () => void;
      const firstPromise = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const fakeDiscovery = {
        syncNow: async () => {
          calls += 1;
          await firstPromise;
        },
      };

      const scheduler = new DiscoveryScheduler({
        discoveryService: fakeDiscovery as unknown as typeof ctx.runtime.discoveryService,
        settingsStore: ctx.runtime.settingsStore,
        logger: ctx.runtime.logger,
      });

      const run1 = scheduler.runTierNow('fast');
      const run2 = await scheduler.runTierNow('fast');
      expect(run2).toBe(false);
      expect(calls).toBe(1);

      releaseFirst();
      expect(await run1).toBe(true);

      // Once finished, subsequent run is allowed again
      const run3 = await scheduler.runTierNow('fast');
      expect(run3).toBe(true);
      expect(calls).toBe(2);
    } finally {
      await ctx.cleanup();
    }
  });

  it('rotates log files when exceeding maxFileBytes and retains bounded backups', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p5-logrot-'));
    try {
      const logPath = path.join(dir, 'autoapply.log');
      const logger = new StructuredLogger(logPath, 50, {
        maxFileBytes: 400,
        maxBackupFiles: 2,
      });

      for (let i = 0; i < 20; i += 1) {
        logger.info('test', `Log entry number ${i} with enough payload text to trigger rotation`);
      }

      expect(fs.existsSync(logPath)).toBe(true);
      expect(fs.existsSync(`${logPath}.1`)).toBe(true);
      expect(fs.existsSync(`${logPath}.2`)).toBe(true);
      expect(fs.existsSync(`${logPath}.3`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
