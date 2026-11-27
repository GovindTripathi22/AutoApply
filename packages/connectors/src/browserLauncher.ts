import fs from 'fs';
import path from 'path';
import type { Browser, BrowserContext, LaunchOptions } from 'playwright';

export const CHROMIUM_INSTALL_MESSAGE =
  'Chromium not found. Run: npx playwright install chromium';

export class ChromiumNotFoundError extends Error {
  readonly code = 'CHROMIUM_NOT_FOUND';

  constructor(details?: string) {
    super(
      details
        ? `${CHROMIUM_INSTALL_MESSAGE} (${details})`
        : CHROMIUM_INSTALL_MESSAGE
    );
    this.name = 'ChromiumNotFoundError';
  }
}

export interface ChromiumAvailability {
  available: boolean;
  executablePath: string | null;
  channel: 'bundled' | 'chrome' | 'msedge' | null;
  error?: string;
}

const managedBrowsers = new Set<Browser>();
const managedContexts = new Set<BrowserContext>();

export function resolveChromiumExecutablePath(
  defaultPath?: string
): string | undefined {
  if (defaultPath && fs.existsSync(defaultPath)) {
    return defaultPath;
  }

  const envPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates = [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  if (fs.existsSync('/ms-playwright')) {
    try {
      const entries = fs.readdirSync('/ms-playwright');
      for (const entry of entries) {
        const shellPath = path.join(
          '/ms-playwright',
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell'
        );
        if (fs.existsSync(shellPath)) return shellPath;
        const fullPath = path.join('/ms-playwright', entry, 'chrome-linux64', 'chrome');
        if (fs.existsSync(fullPath)) return fullPath;
      }
    } catch {
      // Directory unreadable on some hosts; fall through to channel discovery
    }
  }

  return undefined;
}

export interface ChromiumTypeLike {
  executablePath: () => string;
  launch: (options?: LaunchOptions) => Promise<Browser>;
  launchPersistentContext: (
    userDataDir: string,
    options?: Parameters<import('playwright').BrowserType['launchPersistentContext']>[1]
  ) => Promise<BrowserContext>;
}

let testChromiumProvider: (() => Promise<ChromiumTypeLike>) | null = null;

export function setChromiumProviderForTests(
  provider: (() => Promise<ChromiumTypeLike>) | null
): void {
  testChromiumProvider = provider;
}

async function getChromium(): Promise<ChromiumTypeLike> {
  if (testChromiumProvider) {
    return testChromiumProvider();
  }
  const { chromium } = await import('playwright');
  return chromium;
}

function isMissingBrowserError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /executable doesn't exist|browserType\.launch|ENOENT|cannot find|failed to launch|not found|install playwright|channel/i.test(
    msg
  );
}

/**
 * Launches a Playwright Chromium browser using a deterministic fallback order:
 * 1. Playwright bundled Chromium (or resolved local Chromium executable)
 * 2. System Google Chrome (`channel: 'chrome'`)
 * 3. System Microsoft Edge (`channel: 'msedge'`)
 */
export async function launchBrowser(
  options: LaunchOptions = {}
): Promise<Browser> {
  const chromium = await getChromium();
  const bundledPath = options.executablePath ?? resolveChromiumExecutablePath(chromium.executablePath());
  const baseOptions: LaunchOptions = {
    headless: true,
    ...options,
  };

  const attempts: Array<{ label: string; opts: LaunchOptions }> = [
    {
      label: bundledPath ? `bundled(${bundledPath})` : 'bundled',
      opts: bundledPath ? { ...baseOptions, executablePath: bundledPath } : { ...baseOptions },
    },
    {
      label: 'chrome',
      opts: { ...baseOptions, executablePath: undefined, channel: 'chrome' },
    },
    {
      label: 'msedge',
      opts: { ...baseOptions, executablePath: undefined, channel: 'msedge' },
    },
  ];

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.opts);
      managedBrowsers.add(browser);
      browser.on('disconnected', () => {
        managedBrowsers.delete(browser);
      });
      return browser;
    } catch (err) {
      lastError = err;
      if (!isMissingBrowserError(err)) {
        throw err;
      }
    }
  }

  throw new ChromiumNotFoundError(
    lastError instanceof Error ? lastError.message.split('\n')[0] : undefined
  );
}

export type PersistentContextOptions = Parameters<
  import('playwright').BrowserType['launchPersistentContext']
>[1];

/**
 * Launches a Playwright persistent browser context with the same bundled -> Chrome -> Edge fallback.
 */
export async function launchPersistentBrowserContext(
  profileDir: string,
  options: PersistentContextOptions = {}
): Promise<BrowserContext> {
  const chromium = await getChromium();
  const resolvedProfile = path.resolve(profileDir || './data/playwright-profile');
  fs.mkdirSync(resolvedProfile, { recursive: true });

  const bundledPath = options?.executablePath ?? resolveChromiumExecutablePath(chromium.executablePath());
  const baseOptions: PersistentContextOptions = {
    headless: true,
    ...options,
  };

  const attempts: Array<{ label: string; opts: PersistentContextOptions }> = [
    {
      label: bundledPath ? `bundled(${bundledPath})` : 'bundled',
      opts: bundledPath ? { ...baseOptions, executablePath: bundledPath } : { ...baseOptions },
    },
    {
      label: 'chrome',
      opts: { ...baseOptions, executablePath: undefined, channel: 'chrome' },
    },
    {
      label: 'msedge',
      opts: { ...baseOptions, executablePath: undefined, channel: 'msedge' },
    },
  ];

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      const context = await chromium.launchPersistentContext(resolvedProfile, attempt.opts);
      managedContexts.add(context);
      context.on('close', () => {
        managedContexts.delete(context);
      });
      return context;
    } catch (err) {
      lastError = err;
      if (!isMissingBrowserError(err)) {
        throw err;
      }
    }
  }

  throw new ChromiumNotFoundError(
    lastError instanceof Error ? lastError.message.split('\n')[0] : undefined
  );
}

/**
 * Non-destructive availability probe used by /api/health and scripts/doctor.ts.
 */
export async function detectChromiumAvailability(): Promise<ChromiumAvailability> {
  try {
    const chromium = await getChromium();
    const resolved = resolveChromiumExecutablePath(chromium.executablePath());
    if (resolved) {
      return {
        available: true,
        executablePath: resolved,
        channel: 'bundled',
      };
    }

    // Check system Chrome / Edge without launching a window
    const systemChannels: Array<{ channel: 'chrome' | 'msedge'; paths: string[] }> = [
      {
        channel: 'chrome',
        paths: [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ],
      },
      {
        channel: 'msedge',
        paths: [
          '/usr/bin/microsoft-edge',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ],
      },
    ];

    for (const entry of systemChannels) {
      for (const candidate of entry.paths) {
        if (fs.existsSync(candidate)) {
          return {
            available: true,
            executablePath: candidate,
            channel: entry.channel,
          };
        }
      }
    }

    return {
      available: false,
      executablePath: null,
      channel: null,
      error: CHROMIUM_INSTALL_MESSAGE,
    };
  } catch (err) {
    return {
      available: false,
      executablePath: null,
      channel: null,
      error: err instanceof Error ? err.message : CHROMIUM_INSTALL_MESSAGE,
    };
  }
}

export function getManagedBrowserCount(): number {
  return managedBrowsers.size + managedContexts.size;
}

/**
 * Gracefully closes all Playwright browsers and persistent contexts tracked by AutoApply.
 */
export async function closeAllManagedBrowsers(): Promise<void> {
  const contexts = Array.from(managedContexts);
  managedContexts.clear();
  const browsers = Array.from(managedBrowsers);
  managedBrowsers.clear();

  await Promise.allSettled([
    ...contexts.map((ctx) => ctx.close()),
    ...browsers.map((browser) => browser.close()),
  ]);
}
