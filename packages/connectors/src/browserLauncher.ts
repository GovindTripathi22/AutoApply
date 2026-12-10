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

const SYSTEM_CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/google/chrome/chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const SYSTEM_EDGE_PATHS = [
  '/usr/bin/microsoft-edge',
  '/usr/bin/microsoft-edge-stable',
  '/opt/microsoft/msedge/msedge',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const BUNDLED_OR_CHROMIUM_PATHS = [
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
];

export function findExecutableOnPath(
  binaryNames: string[],
  envPath: string = process.env.PATH ?? '',
  existsFn: (filePath: string) => boolean = fs.existsSync
): string | undefined {
  if (!envPath) return undefined;
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const bin of binaryNames) {
      const fullPath = path.join(dir, bin);
      if (existsFn(fullPath)) {
        return fullPath;
      }
    }
  }
  return undefined;
}

export function resolveBundledChromiumPath(
  defaultPath?: string,
  existsFn: (filePath: string) => boolean = fs.existsSync
): string | undefined {
  if (defaultPath && existsFn(defaultPath)) {
    return defaultPath;
  }

  const envPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (envPath && existsFn(envPath)) {
    return envPath;
  }

  for (const candidate of BUNDLED_OR_CHROMIUM_PATHS) {
    if (existsFn(candidate)) {
      return candidate;
    }
  }

  if (existsFn('/ms-playwright')) {
    try {
      const entries = fs.readdirSync('/ms-playwright');
      for (const entry of entries) {
        const shellPath = path.join(
          '/ms-playwright',
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell'
        );
        if (existsFn(shellPath)) return shellPath;
        const fullPath = path.join('/ms-playwright', entry, 'chrome-linux64', 'chrome');
        if (existsFn(fullPath)) return fullPath;
      }
    } catch {
      // Directory unreadable on some hosts; fall through to channel discovery
    }
  }

  const pathChromium = findExecutableOnPath(['chromium', 'chromium-browser'], process.env.PATH ?? '', existsFn);
  if (pathChromium) return pathChromium;

  return undefined;
}

export function resolveSystemBrowserCandidate(
  existsFn: (filePath: string) => boolean = fs.existsSync,
  envPath: string = process.env.PATH ?? ''
): { channel: 'chrome' | 'msedge'; executablePath: string } | null {
  for (const candidate of SYSTEM_CHROME_PATHS) {
    if (existsFn(candidate)) {
      return { channel: 'chrome', executablePath: candidate };
    }
  }
  const pathChrome = findExecutableOnPath(
    ['google-chrome', 'google-chrome-stable', 'chrome', 'chrome.exe'],
    envPath,
    existsFn
  );
  if (pathChrome) {
    return { channel: 'chrome', executablePath: pathChrome };
  }

  for (const candidate of SYSTEM_EDGE_PATHS) {
    if (existsFn(candidate)) {
      return { channel: 'msedge', executablePath: candidate };
    }
  }
  const pathEdge = findExecutableOnPath(
    ['microsoft-edge', 'microsoft-edge-stable', 'msedge', 'msedge.exe'],
    envPath,
    existsFn
  );
  if (pathEdge) {
    return { channel: 'msedge', executablePath: pathEdge };
  }

  return null;
}

export function resolveChromiumExecutablePath(
  defaultPath?: string
): string | undefined {
  const bundled = resolveBundledChromiumPath(defaultPath);
  if (bundled) return bundled;
  return resolveSystemBrowserCandidate()?.executablePath;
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
 * Distinguishes bundled Chromium from system Chrome and Microsoft Edge (including PATH binaries).
 */
export async function detectChromiumAvailability(options?: {
  existsFn?: (filePath: string) => boolean;
  envPath?: string;
}): Promise<ChromiumAvailability> {
  const existsFn = options?.existsFn ?? fs.existsSync;
  const envPath = options?.envPath ?? process.env.PATH ?? '';
  try {
    const chromium = await getChromium();
    const bundled = resolveBundledChromiumPath(chromium.executablePath(), existsFn);
    if (bundled) {
      const lower = bundled.toLowerCase();
      const channel: 'bundled' | 'chrome' | 'msedge' = lower.includes('msedge') || lower.includes('edge')
        ? 'msedge'
        : lower.includes('google-chrome') || lower.includes('google chrome') || lower.endsWith('chrome.exe')
          ? 'chrome'
          : 'bundled';
      return {
        available: true,
        executablePath: bundled,
        channel,
      };
    }

    const systemBrowser = resolveSystemBrowserCandidate(existsFn, envPath);
    if (systemBrowser) {
      return {
        available: true,
        executablePath: systemBrowser.executablePath,
        channel: systemBrowser.channel,
      };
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
