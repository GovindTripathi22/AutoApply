import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHROMIUM_INSTALL_MESSAGE,
  ChromiumNotFoundError,
  SettingsStore,
  createDatabase,
  isAllowedOrigin,
  isPlaceholderValue,
  launchBrowser,
  launchPersistentBrowserContext,
  normalizeConfiguredValue,
  resolveMigrationsFolder,
  setChromiumProviderForTests,
} from '../index';
import { resolveServerConfig } from '../../../../server';

describe('Phase 1: Install, Start & Configuration Reliability', () => {
  afterEach(() => {
    setChromiumProviderForTests(null);
  });

  it('detects and filters placeholder secret and URL values', () => {
    expect(isPlaceholderValue('MY_GEMINI_API_KEY')).toBe(true);
    expect(isPlaceholderValue('YOUR_API_KEY')).toBe(true);
    expect(isPlaceholderValue('MY_APP_URL')).toBe(true);
    expect(isPlaceholderValue('CHANGE_ME')).toBe(true);
    expect(isPlaceholderValue('REPLACE_WITH_KEY')).toBe(true);
    expect(isPlaceholderValue('<your-token>')).toBe(true);
    expect(isPlaceholderValue('EXAMPLE_SECRET')).toBe(true);
    expect(isPlaceholderValue('PLACEHOLDER_VALUE')).toBe(true);

    expect(isPlaceholderValue('AIzaSyRealKey12345')).toBe(false);
    expect(isPlaceholderValue('gsk_realGroqKey987')).toBe(false);
    expect(normalizeConfiguredValue('MY_GEMINI_API_KEY')).toBeNull();
    expect(normalizeConfiguredValue('  AIzaSyRealKey12345  ')).toBe('AIzaSyRealKey12345');

    // Placeholder env keys must be treated as unset in SettingsStore
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    try {
      process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
      process.env.GROQ_API_KEY = 'YOUR_GROQ_KEY';
      const dbCtx = createDatabase(':memory:');
      const store = new SettingsStore({ db: dbCtx.db });
      expect(store.getSecret('gemini_api_key')).toBeNull();
      expect(store.getSecret('groq_api_key')).toBeNull();
      expect(store.getSecretStatus().geminiKeyConfigured).toBe(false);
      expect(store.getSecretStatus().groqKeyConfigured).toBe(false);
      expect(() => store.setSecret('gemini_api_key', 'MY_GEMINI_API_KEY')).toThrow(/placeholder/i);
      dbCtx.close();
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prevGroq;
    }

    // Placeholder APP_URL must not break or widen isAllowedOrigin
    expect(
      isAllowedOrigin({
        origin: 'http://127.0.0.1:3000',
        host: '127.0.0.1:3000',
        appUrl: 'MY_APP_URL',
      })
    ).toBe(true);
    expect(
      isAllowedOrigin({
        origin: 'https://evil.example',
        host: '127.0.0.1:3000',
        appUrl: 'MY_APP_URL',
      })
    ).toBe(false);
  });

  it('resolves Drizzle migrations folder independent of process.cwd()', () => {
    const migrationsDir = resolveMigrationsFolder();
    expect(fs.existsSync(migrationsDir)).toBe(true);
    expect(fs.existsSync(path.join(migrationsDir, 'meta', '_journal.json'))).toBe(true);
  });

  it('parses CLI mode flags before NODE_ENV and supports local vs hosted defaults', () => {
    // --dev overrides NODE_ENV=production
    const devOverride = resolveServerConfig(['--dev'], { NODE_ENV: 'production' });
    expect(devOverride.mode).toBe('dev');
    expect(devOverride.host).toBe('127.0.0.1');
    expect(devOverride.trustProxy).toBe(0);
    expect(devOverride.port).toBe(3000);

    // --production forces production mode
    const prodOverride = resolveServerConfig(['--production'], { NODE_ENV: 'development' });
    expect(prodOverride.mode).toBe('production');

    // Hosted detection defaults to 0.0.0.0 and TRUST_PROXY=1
    const hostedCfg = resolveServerConfig(['--dev'], { K_SERVICE: 'autoapply-web' });
    expect(hostedCfg.host).toBe('0.0.0.0');
    expect(hostedCfg.trustProxy).toBe(1);

    // Explicit HOST, PORT, TRUST_PROXY, DATA_DIR overrides
    const customCfg = resolveServerConfig(['--dev'], {
      HOST: '0.0.0.0',
      PORT: '4123',
      TRUST_PROXY: '2',
      DATA_DIR: '/tmp/autoapply-custom-data',
    });
    expect(customCfg.host).toBe('0.0.0.0');
    expect(customCfg.port).toBe(4123);
    expect(customCfg.trustProxy).toBe(2);
    expect(customCfg.dataDir).toBe('/tmp/autoapply-custom-data');
  });

  it('falls back bundled -> chrome -> msedge and throws an actionable ChromiumNotFoundError when all fail', async () => {
    const attemptedChannels: Array<string | undefined> = [];

    // Case 1: bundled fails, chrome succeeds
    const fakeBrowser = {
      on: () => {},
      close: async () => {},
    } as unknown as import('playwright').Browser;

    setChromiumProviderForTests(async () => ({
      executablePath: () => '/nonexistent/chromium',
      launch: async (opts) => {
        attemptedChannels.push(opts?.channel);
        if (opts?.channel === 'chrome') {
          return fakeBrowser;
        }
        throw new Error("browserType.launch: Executable doesn't exist at /nonexistent/chromium");
      },
      launchPersistentContext: async () => {
        throw new Error("browserType.launchPersistentContext: Executable doesn't exist");
      },
    }));

    const browser = await launchBrowser({ headless: true });
    expect(browser).toBe(fakeBrowser);
    expect(attemptedChannels).toEqual([undefined, 'chrome']);

    // Case 2: all 3 attempts fail -> ChromiumNotFoundError with install command
    const failedChannels: Array<string | undefined> = [];
    setChromiumProviderForTests(async () => ({
      executablePath: () => '/nonexistent/chromium',
      launch: async (opts) => {
        failedChannels.push(opts?.channel);
        throw new Error("browserType.launch: Executable doesn't exist");
      },
      launchPersistentContext: async (_dir, opts) => {
        failedChannels.push(opts?.channel);
        throw new Error("browserType.launchPersistentContext: Executable doesn't exist");
      },
    }));

    await expect(launchBrowser({ headless: true })).rejects.toThrow(ChromiumNotFoundError);
    await expect(launchBrowser({ headless: true })).rejects.toThrow(CHROMIUM_INSTALL_MESSAGE);
    expect(failedChannels.slice(0, 3)).toEqual([undefined, 'chrome', 'msedge']);

    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-prof-'));
    try {
      await expect(launchPersistentBrowserContext(tmpProfile)).rejects.toThrow(
        CHROMIUM_INSTALL_MESSAGE
      );
    } finally {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    }
  });
});
