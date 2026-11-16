import { describe, expect, it } from 'vitest';
import { AppSettingsSchema, DEFAULT_APP_SETTINGS, IPC_CONTRACT } from '@autoapply/shared';

describe('Shared IPC Contract & Schemas', () => {
  it('validates default app settings cleanly', () => {
    const parsed = AppSettingsSchema.safeParse(DEFAULT_APP_SETTINGS);
    expect(parsed.success).toBe(true);
  });

  it('defines all required Phase 0 IPC channels', () => {
    const channels = Object.keys(IPC_CONTRACT);
    expect(channels).toContain('settings:get');
    expect(channels).toContain('settings:update');
    expect(channels).toContain('llm:testConnection');
    expect(channels).toContain('llm:generate');
    expect(channels).toContain('llm:embed');
    expect(channels).toContain('logs:list');
    expect(channels).toContain('audit:list');
    expect(channels).toContain('db:stats');
  });
});
