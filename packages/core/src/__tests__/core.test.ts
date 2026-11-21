import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AuditAndRateLimiter,
  GroqLlmProvider,
  IpcValidationError,
  LocalAesSecretEncryptor,
  OllamaLlmProvider,
  SettingsStore,
  StructuredLogger,
  createDatabase,
  dispatchIpc,
  parseAndValidateJson,
  withRetry,
  type CoreRuntime,
} from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 0 Core Services', () => {
  it('runs Drizzle SQLite migrations and creates all required tables', () => {
    const dbCtx = createDatabase(':memory:');
    const rows = dbCtx.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = rows.map((r) => r.name);

    expect(names).toContain('settings');
    expect(names).toContain('encrypted_secrets');
    expect(names).toContain('audit_logs');
    expect(names).toContain('user_profile');
    expect(names).toContain('projects');
    expect(names).toContain('jobs');
    expect(names).toContain('applications');
    dbCtx.close();
  });

  it('encrypts secrets and persists settings in SettingsStore', () => {
    const dir = makeTempDir();
    const dbCtx = createDatabase(path.join(dir, 'test.db'));
    const encryptor = new LocalAesSecretEncryptor(path.join(dir, 'vault.key'));
    const store = new SettingsStore({ db: dbCtx.db, encryptor });

    const defaults = store.getSettings();
    expect(defaults.activeProvider).toBe('ollama');
    expect(defaults.onboardingCompleted).toBe(false);

    const updated = store.updateSettings({
      activeProvider: 'gemini',
      onboardingCompleted: true,
      maxExternalActionsPerMinute: 8,
    });
    expect(updated.activeProvider).toBe('gemini');
    expect(store.getSettings().onboardingCompleted).toBe(true);

    store.setSecret('groq_api_key', 'gsk_super_secret_value_123');
    expect(store.getSecret('groq_api_key')).toBe('gsk_super_secret_value_123');

    const rawRow = dbCtx.sqlite
      .prepare("SELECT ciphertext FROM encrypted_secrets WHERE key = 'groq_api_key'")
      .get() as { ciphertext: string };
    expect(rawRow.ciphertext).not.toContain('gsk_super_secret_value_123');

    dbCtx.close();
  });

  it('logs structured JSON lines to file, redacts secrets, and supports filtering', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'logs', 'autoapply.log');
    const logger = new StructuredLogger(logPath);

    logger.info('settings', 'Updated provider', { apiKey: 'secret-123', provider: 'ollama' });
    logger.warn('llm', 'Slow response', { latencyMs: 1400 });
    logger.error('ipc', 'Invalid request');

    const fileContent = fs.readFileSync(logPath, 'utf8');
    expect(fileContent).not.toContain('secret-123');
    expect(fileContent).toContain('[REDACTED]');

    expect(logger.query({ level: 'error' })).toHaveLength(1);
    expect(logger.query({ search: 'ollama' })).toHaveLength(1);

    logger.clear();
    expect(logger.query({ level: 'info' }).some((e) => e.scope === 'logger')).toBe(true);
  });

  it('enforces per-minute and per-day limits and records audit logs', async () => {
    const dbCtx = createDatabase(':memory:');
    const limiter = new AuditAndRateLimiter({ db: dbCtx.db });
    const now = new Date('2026-11-16T12:00:00.000Z');

    await limiter.guardExternalAction(
      {
        actionType: 'apply',
        target: 'https://example.com/job/1',
        limits: { maxPerMinute: 1, maxPerDay: 5 },
        now,
      },
      async () => 'ok'
    );

    await expect(
      limiter.guardExternalAction(
        {
          actionType: 'apply',
          target: 'https://example.com/job/2',
          limits: { maxPerMinute: 1, maxPerDay: 5 },
          now: new Date(now.getTime() + 10_000),
        },
        async () => 'should-fail'
      )
    ).rejects.toThrow(/Per-minute limit/);

    const audits = limiter.listAuditLogs(10);
    expect(audits).toHaveLength(2);
    expect(audits[0].status).toBe('rate_limited');
    expect(audits[1].status).toBe('succeeded');
    dbCtx.close();
  });

  it('retries transient LLM failures and validates JSON output with Zod', async () => {
    let calls = 0;
    const { result, attempts } = await withRetry(
      async () => {
        calls++;
        if (calls < 2) {
          throw new Error('503 Service Unavailable');
        }
        return 'ok';
      },
      { baseDelayMs: 5, maxDelayMs: 10 }
    );
    expect(result).toBe('ok');
    expect(attempts).toBe(2);

    const schema = z.object({ ok: z.boolean(), count: z.number() });
    const parsed = parseAndValidateJson('```json\n{"ok": true, "count": 3}\n```', schema);
    expect(parsed).toEqual({ ok: true, count: 3 });

    expect(() => parseAndValidateJson('{"ok": "yes"}', schema)).toThrow(
      /schema validation failed/i
    );
  });

  it('executes Ollama and Groq provider generate/embed/testConnection', async () => {
    const ollamaFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }), {
          status: 200,
        });
      }
      if (url.endsWith('/api/generate')) {
        return new Response(JSON.stringify({ response: '{"role":"Engineer"}' }), { status: 200 });
      }
      if (url.endsWith('/api/embed')) {
        return new Response(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3]] }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const ollama = new OllamaLlmProvider({
      baseUrl: 'http://127.0.0.1:11434',
      chatModel: 'llama3.2',
      embedModel: 'nomic-embed-text',
      fetchFn: ollamaFetch as typeof fetch,
    });

    const conn = await ollama.testConnection();
    expect(conn.ok).toBe(true);

    const gen = await ollama.generate('Extract role', z.object({ role: z.string() }));
    expect(gen.parsed).toEqual({ role: 'Engineer' });

    const emb = await ollama.embed('hello');
    expect(emb.dimensions).toBe(3);

    const groqFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"status":"ok","provider":"groq"}' } }],
        }),
        { status: 200 }
      );
    });
    const groq = new GroqLlmProvider({
      apiKey: 'gsk_test',
      chatModel: 'llama-3.3-70b-versatile',
      fetchFn: groqFetch as typeof fetch,
    });
    const groqConn = await groq.testConnection();
    expect(groqConn.ok).toBe(true);
    await expect(groq.embed('test')).rejects.toThrow(/does not expose/);
  });

  it('validates typed IPC payloads via Zod in dispatchIpc', async () => {
    const dir = makeTempDir();
    const { createCoreRuntime } = await import('@autoapply/core');
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'ipc.db'),
      logPath: path.join(dir, 'ipc.log'),
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    const stats = await dispatchIpc(runtime, 'db:stats');
    expect(stats.schemaVersion).toBe('0007_outreach_and_platforms');

    await expect(
      dispatchIpc(runtime, 'settings:update', { ollamaBaseUrl: 'not-a-url' })
    ).rejects.toThrow(IpcValidationError);

    const updated = await dispatchIpc(runtime, 'settings:update', {
      runInBackgroundTray: false,
    });
    expect(updated.settings.runInBackgroundTray).toBe(false);

    runtime.dbCtx.close();
  });
});
