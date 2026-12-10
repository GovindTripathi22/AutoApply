import fs from 'fs';
import path from 'path';
import type { BrowserContext } from 'playwright';
import { eq } from 'drizzle-orm';
import { launchPersistentBrowserContext } from '@autoapply/connectors';
import type {
  PlatformConnectionKey,
  PlatformConnectionRecord,
  PlatformConnectionStatus,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { platformConnectionsTable } from '../db/schema';
import type { DiscoveryService } from '../discovery/discoveryService';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';

export interface PlatformSpec {
  platform: PlatformConnectionKey;
  label: string;
  loginUrl: string;
  cookieDomains: string[];
}

export const SUPPORTED_PLATFORM_SPECS: PlatformSpec[] = [
  {
    platform: 'linkedin',
    label: 'LinkedIn',
    loginUrl: 'https://www.linkedin.com/login',
    cookieDomains: ['linkedin.com'],
  },
  {
    platform: 'workatastartup',
    label: 'Work at a Startup (YC)',
    loginUrl: 'https://www.workatastartup.com/',
    cookieDomains: ['workatastartup.com', 'ycombinator.com'],
  },
  {
    platform: 'naukri',
    label: 'Naukri',
    loginUrl: 'https://www.naukri.com/nlogin/login',
    cookieDomains: ['naukri.com'],
  },
  {
    platform: 'foundit',
    label: 'Foundit',
    loginUrl: 'https://www.foundit.in/rio/login',
    cookieDomains: ['foundit.in'],
  },
  {
    platform: 'instahyre',
    label: 'Instahyre',
    loginUrl: 'https://www.instahyre.com/login/',
    cookieDomains: ['instahyre.com'],
  },
  {
    platform: 'wellfound',
    label: 'Wellfound',
    loginUrl: 'https://wellfound.com/login',
    cookieDomains: ['wellfound.com'],
  },
];

function rowToRecord(
  row: typeof platformConnectionsTable.$inferSelect
): PlatformConnectionRecord {
  return {
    platform: row.platform as PlatformConnectionKey,
    label: row.label,
    loginUrl: row.loginUrl,
    connected: Boolean(row.connected),
    status: row.status as PlatformConnectionStatus,
    accountHint: row.accountHint,
    lastConnectedAt: row.lastConnectedAt ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
  };
}

export class PlatformAuthService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly discoveryService: DiscoveryService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private activeLoginContext: BrowserContext | null = null;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    discoveryService: DiscoveryService;
    rateLimiter: AuditAndRateLimiter;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.discoveryService = options.discoveryService;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
    this.ensureDefaults();
  }

  async closeActiveLoginBrowser(): Promise<void> {
    const ctx = this.activeLoginContext;
    this.activeLoginContext = null;
    if (ctx) {
      try {
        await ctx.close();
      } catch (err) {
        this.logger?.warn('platforms', 'Failed closing previous platform login browser', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private ensureDefaults(): void {
    for (const spec of SUPPORTED_PLATFORM_SPECS) {
      const existing = this.db
        .select()
        .from(platformConnectionsTable)
        .where(eq(platformConnectionsTable.platform, spec.platform))
        .get();
      if (!existing) {
        this.db
          .insert(platformConnectionsTable)
          .values({
            platform: spec.platform,
            label: spec.label,
            loginUrl: spec.loginUrl,
            connected: 0,
            status: 'needs_login',
            accountHint: '',
            lastConnectedAt: null,
            lastCheckedAt: null,
          })
          .run();
      }
    }
  }

  listConnections(): PlatformConnectionRecord[] {
    this.ensureDefaults();
    const rows = this.db.select().from(platformConnectionsTable).all();
    const byKey = new Map(rows.map((r) => [r.platform, r]));
    return SUPPORTED_PLATFORM_SPECS.map((spec) => {
      const row = byKey.get(spec.platform)!;
      return rowToRecord(row);
    });
  }

  private hasGraphicalDisplay(): boolean {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      return true;
    }
    return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  }

  async startLogin(platform: PlatformConnectionKey): Promise<{
    connection: PlatformConnectionRecord;
    launchedNativeBrowser: boolean;
    message: string;
  }> {
    this.ensureDefaults();
    const spec = SUPPORTED_PLATFORM_SPECS.find((s) => s.platform === platform);
    if (!spec) {
      throw new Error(`Unsupported platform: ${platform}`);
    }

    const nowIso = new Date().toISOString();
    const settings = this.settingsStore.getSettings();
    const profileDir = path.resolve(process.cwd(), settings.playwrightProfileDir || './data/playwright-profile');
    fs.mkdirSync(profileDir, { recursive: true });

    let launchedNativeBrowser = false;
    let message = `Opened ${spec.label} login page. Sign in there, then click "I'm Signed In" to sync ${spec.label} with AutoApply.`;

    // If running locally on a desktop with a graphical display (Electron / local dev), launch persistent Playwright browser so cookies are captured automatically.
    if (this.hasGraphicalDisplay()) {
      await this.closeActiveLoginBrowser();
      try {
        const ctx = await launchPersistentBrowserContext(profileDir, {
          headless: false,
          viewport: { width: 1200, height: 820 },
        });
        this.activeLoginContext = ctx;
        ctx.on('close', () => {
          if (this.activeLoginContext === ctx) {
            this.activeLoginContext = null;
          }
        });
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        try {
          await page.goto(spec.loginUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        } catch (navErr) {
          this.logger?.warn('platforms', `Initial navigation to ${spec.loginUrl} timed out or aborted`, {
            platform,
            error: navErr instanceof Error ? navErr.message : String(navErr),
          });
        }
        launchedNativeBrowser = true;
        message = `Launched persistent browser window for ${spec.label}. Sign in there and click "I'm Signed In" to verify.`;
      } catch (err) {
        launchedNativeBrowser = false;
        const reason = err instanceof Error ? err.message : String(err);
        this.logger?.warn('platforms', `Could not launch native login browser for ${spec.label}`, {
          platform,
          error: reason,
        });
        message = `Could not launch local browser (${reason}). Open ${spec.loginUrl} in your browser or run "npx playwright install chromium", then click "I'm Signed In".`;
      }
    }

    this.db
      .update(platformConnectionsTable)
      .set({
        status: 'opening',
        lastCheckedAt: nowIso,
      })
      .where(eq(platformConnectionsTable.platform, platform))
      .run();

    this.rateLimiter.recordAudit({
      actionType: 'platform_login',
      target: platform,
      status: 'allowed',
      details: { loginUrl: spec.loginUrl, launchedNativeBrowser },
    });

    this.logger?.info('platforms', `Initiated ${spec.label} sign-in`, {
      platform,
      launchedNativeBrowser,
    });

    const row = this.db
      .select()
      .from(platformConnectionsTable)
      .where(eq(platformConnectionsTable.platform, platform))
      .get()!;

    return {
      connection: rowToRecord(row),
      launchedNativeBrowser,
      message,
    };
  }

  confirmConnected(platform: PlatformConnectionKey, accountHint?: string): PlatformConnectionRecord {
    this.ensureDefaults();
    const spec = SUPPORTED_PLATFORM_SPECS.find((s) => s.platform === platform);
    if (!spec) {
      throw new Error(`Unsupported platform: ${platform}`);
    }

    // Close login window cleanly so headless apply/discovery does not hit Chromium SingletonLock
    void this.closeActiveLoginBrowser();

    const nowIso = new Date().toISOString();
    const hint = (accountHint ?? '').trim() || `${spec.label} session active`;

    this.db
      .update(platformConnectionsTable)
      .set({
        connected: 1,
        status: 'connected',
        accountHint: hint,
        lastConnectedAt: nowIso,
        lastCheckedAt: nowIso,
      })
      .where(eq(platformConnectionsTable.platform, platform))
      .run();

    // Auto-enable matching browser discovery connector so newly connected sites start working
    try {
      this.discoveryService.toggleConnector(platform, true);
    } catch (err) {
      this.logger?.debug('platforms', `Skipping auto-toggle for connector ${platform}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this.rateLimiter.recordAudit({
      actionType: 'platform_login',
      target: platform,
      status: 'succeeded',
      details: { accountHint: hint },
    });

    this.logger?.info('platforms', `Connected ${spec.label} account`, {
      platform,
      accountHint: hint,
    });

    const row = this.db
      .select()
      .from(platformConnectionsTable)
      .where(eq(platformConnectionsTable.platform, platform))
      .get()!;
    return rowToRecord(row);
  }

  disconnect(platform: PlatformConnectionKey): PlatformConnectionRecord {
    this.ensureDefaults();
    void this.closeActiveLoginBrowser();
    const nowIso = new Date().toISOString();

    this.db
      .update(platformConnectionsTable)
      .set({
        connected: 0,
        status: 'needs_login',
        accountHint: '',
        lastCheckedAt: nowIso,
      })
      .where(eq(platformConnectionsTable.platform, platform))
      .run();

    try {
      this.discoveryService.toggleConnector(platform, false);
    } catch (err) {
      this.logger?.debug('platforms', `Skipping auto-disable for connector ${platform}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this.rateLimiter.recordAudit({
      actionType: 'platform_login',
      target: platform,
      status: 'succeeded',
      details: { disconnected: true },
    });

    const row = this.db
      .select()
      .from(platformConnectionsTable)
      .where(eq(platformConnectionsTable.platform, platform))
      .get()!;
    return rowToRecord(row);
  }
}
