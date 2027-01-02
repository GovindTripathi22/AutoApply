import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  detectChromiumAvailability,
  type ChromiumAvailability,
} from '@autoapply/connectors';
import type {
  AppSettings,
  AutoApplyPreflightStatus,
  GateCheck,
  GateCheckId,
  PreRunGateResult,
} from '@autoapply/shared';
import { resolveMigrationsFolder } from '../db/client';
import { isPlaceholderValue, type SettingsStore } from '../settings';

export type { GateCheck, GateCheckId, PreRunGateResult };

export const PRE_RUN_GATE_CACHE_TTL_MS = 10 * 60 * 1000;

export interface PreRunGateDeps {
  settingsStore: SettingsStore;
  getPreflightStatus: () => AutoApplyPreflightStatus;
  isEmailTransportConfigured: (settings: AppSettings) => boolean;
  dataDir?: string;
  detectChromiumFn?: () => Promise<ChromiumAvailability>;
  resolveMigrationsFolderFn?: () => string;
  nowFn?: () => Date;
  nodeVersion?: string;
  sqliteProbeFn?: () => string;
}

export interface RunPreRunGateOptions {
  forceRefresh?: boolean;
  autonomousScreeningAnswering?: boolean;
}

/**
 * Aligns Chromium severity between Doctor CLI and Apply Engine (D30):
 * missing Chromium is fatal (`fail`) whenever automated applying is enabled,
 * and a warning (`warn`) only when apply mode is strictly `'manual'`.
 */
export function getDoctorChromiumSeverity(applyMode?: string | null): 'fail' | 'warn' {
  return (applyMode ?? '').trim().toLowerCase() === 'manual' ? 'warn' : 'fail';
}

function defaultSqliteProbe(): string {
  const db = new Database(':memory:');
  try {
    const row = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
    return row.version;
  } finally {
    db.close();
  }
}

function resolveDefaultDataDir(): string {
  const raw = (process.env.DATA_DIR ?? '').trim();
  if (raw) {
    return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
  }
  return path.resolve(process.cwd(), 'data');
}

function isAnyAutomatedApplyEnabled(settings: AppSettings): boolean {
  return Object.values(settings.applyModeBySource).some((mode) => mode !== 'manual');
}

function computeGateSettingsHash(
  deps: PreRunGateDeps,
  settings: AppSettings,
  preflight: AutoApplyPreflightStatus,
  autonomousScreeningAnswering: boolean
): string {
  const secretStatus = deps.settingsStore.getSecretStatus();
  const payload = {
    activeProvider: settings.activeProvider,
    ollamaBaseUrl: settings.ollamaBaseUrl,
    emailTransport: settings.emailTransport,
    smtpHost: settings.smtpHost,
    smtpUser: settings.smtpUser,
    applyModeBySource: settings.applyModeBySource,
    playwrightProfileDir: settings.playwrightProfileDir,
    secretStatus,
    autonomousScreeningAnswering,
    preflightReady: preflight.ready,
    resumeReady: preflight.resumeReady,
    missingRequired: preflight.missingRequired,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function runPreRunGate(
  deps: PreRunGateDeps,
  options?: RunPreRunGateOptions
): Promise<PreRunGateResult> {
  const settings = deps.settingsStore.getSettings();
  const preflight = deps.getPreflightStatus();
  const checks: GateCheck[] = [];

  // 1. Node.js version (>= 22)
  const rawNodeVersion = deps.nodeVersion ?? process.versions.node;
  const major = Number(rawNodeVersion.split('.')[0]);
  if (Number.isFinite(major) && major >= 22) {
    checks.push({
      id: 'node_version',
      status: 'pass',
      detail: `Node.js v${rawNodeVersion} (>= 22 required).`,
      blocksRun: true,
    });
  } else {
    checks.push({
      id: 'node_version',
      status: 'fail',
      detail: `Node.js v${rawNodeVersion} detected; Node.js 22 or newer is required.`,
      blocksRun: true,
    });
  }

  // 2. Native better-sqlite3 check
  try {
    const version = (deps.sqliteProbeFn ?? defaultSqliteProbe)();
    checks.push({
      id: 'sqlite_native',
      status: 'pass',
      detail: `SQLite loaded cleanly (v${version}).`,
      blocksRun: true,
    });
  } catch (err) {
    checks.push({
      id: 'sqlite_native',
      status: 'fail',
      detail: `SQLite native addon failed: ${err instanceof Error ? err.message : String(err)}. Run "npm rebuild better-sqlite3".`,
      blocksRun: true,
    });
  }

  // 3. Drizzle migrations folder
  try {
    const migrationsDir = (deps.resolveMigrationsFolderFn ?? resolveMigrationsFolder)();
    checks.push({
      id: 'migrations',
      status: 'pass',
      detail: `Migrations folder ready (${migrationsDir}).`,
      blocksRun: true,
    });
  } catch (err) {
    checks.push({
      id: 'migrations',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
      blocksRun: true,
    });
  }

  // 4. Writable data directory
  const dataDir = deps.dataDir ?? resolveDefaultDataDir();
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const probePath = path.join(dataDir, `.prerun-write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probePath, 'ok', 'utf8');
    fs.unlinkSync(probePath);
    checks.push({
      id: 'data_dir',
      status: 'pass',
      detail: `Data directory is writable (${dataDir}).`,
      blocksRun: true,
    });
  } catch (err) {
    checks.push({
      id: 'data_dir',
      status: 'fail',
      detail: `Cannot write to data directory ${dataDir}: ${err instanceof Error ? err.message : String(err)}.`,
      blocksRun: true,
    });
  }

  // 5. Chromium availability (blocksRun: true)
  const automatedApplyEnabled = isAnyAutomatedApplyEnabled(settings);
  const chromium = await (deps.detectChromiumFn ?? detectChromiumAvailability)();
  if (chromium.available) {
    checks.push({
      id: 'chromium',
      status: 'pass',
      detail: `Chromium available via ${chromium.channel} (${chromium.executablePath}).`,
      blocksRun: true,
    });
  } else {
    const severity = getDoctorChromiumSeverity(automatedApplyEnabled ? 'auto' : 'manual');
    checks.push({
      id: 'chromium',
      status: severity,
      detail:
        'Chromium browser is not installed. Automated form filling and PDF generation require it. Run: npx playwright install chromium',
      fixAction: { kind: 'install_chromium' },
      blocksRun: severity === 'fail',
    });
  }

  // 6. Preflight profile fields
  const missingProfileFields = [...preflight.missingRequired];
  if (!preflight.resumeReady && !missingProfileFields.includes('Resume / Skills')) {
    missingProfileFields.push('Resume / Skills');
  }
  if (preflight.ready && missingProfileFields.length === 0) {
    checks.push({
      id: 'preflight_profile',
      status: 'pass',
      detail: 'Required candidate profile details and resume data are complete.',
      blocksRun: true,
    });
  } else {
    checks.push({
      id: 'preflight_profile',
      status: 'fail',
      detail: `Missing required profile details: ${missingProfileFields.join(', ')}.`,
      fixAction: { kind: 'open_profile', target: 'preflight' },
      blocksRun: true,
    });
  }

  // 7. AI provider (blocks ONLY when autonomous screening answering is enabled)
  const autonomousScreeningEnabled = Boolean(options?.autonomousScreeningAnswering);
  const secretStatus = deps.settingsStore.getSecretStatus();
  const provider = settings.activeProvider;
  const providerConfigured =
    provider === 'ollama'
      ? Boolean(settings.ollamaBaseUrl && !isPlaceholderValue(settings.ollamaBaseUrl))
      : provider === 'gemini'
        ? secretStatus.geminiKeyConfigured ||
          Boolean(process.env.GEMINI_API_KEY && !isPlaceholderValue(process.env.GEMINI_API_KEY))
        : secretStatus.groqKeyConfigured ||
          Boolean(process.env.GROQ_API_KEY && !isPlaceholderValue(process.env.GROQ_API_KEY));

  if (providerConfigured) {
    checks.push({
      id: 'ai_provider',
      status: 'pass',
      detail: `AI provider (${provider}) is configured.`,
      blocksRun: autonomousScreeningEnabled,
    });
  } else {
    checks.push({
      id: 'ai_provider',
      status: autonomousScreeningEnabled ? 'fail' : 'warn',
      detail: autonomousScreeningEnabled
        ? `AI provider (${provider}) must be configured before autonomous screening answering can run.`
        : `AI provider (${provider}) is not configured; deterministic profile and answer-bank rules will be used.`,
      fixAction: { kind: 'open_settings', target: 'ai' },
      blocksRun: autonomousScreeningEnabled,
    });
  }

  // 8. Mail transport (NEVER blocks; sets excludeEmailOnlyJobs when absent)
  const mailConfigured = deps.isEmailTransportConfigured(settings);
  const excludeEmailOnlyJobs = !mailConfigured;
  if (mailConfigured) {
    checks.push({
      id: 'mail_transport',
      status: 'pass',
      detail: `Email transport (${settings.emailTransport}) is configured.`,
      blocksRun: false,
    });
  } else {
    checks.push({
      id: 'mail_transport',
      status: 'warn',
      detail:
        'SMTP / Gmail is not configured. Email-only openings will be routed to Needs Review instead of failing.',
      fixAction: { kind: 'open_settings', target: 'email' },
      blocksRun: false,
    });
  }

  const blockingIds = checks
    .filter((check) => check.status === 'fail' && check.blocksRun)
    .map((check) => check.id);

  return {
    ready: blockingIds.length === 0,
    checks,
    blockingIds,
    missingProfileFields,
    excludeEmailOnlyJobs,
  };
}

export class PreRunGateCache {
  private cached: {
    key: string;
    expiresAtMs: number;
    result: PreRunGateResult;
  } | null = null;

  constructor(
    private readonly deps: PreRunGateDeps,
    private readonly ttlMs = PRE_RUN_GATE_CACHE_TTL_MS
  ) {}

  invalidate(): void {
    this.cached = null;
  }

  async run(options?: RunPreRunGateOptions): Promise<PreRunGateResult> {
    const nowMs = (this.deps.nowFn ?? (() => new Date()))().getTime();
    const settings = this.deps.settingsStore.getSettings();
    const preflight = this.deps.getPreflightStatus();
    const key = computeGateSettingsHash(
      this.deps,
      settings,
      preflight,
      Boolean(options?.autonomousScreeningAnswering)
    );

    if (
      !options?.forceRefresh &&
      this.cached &&
      this.cached.key === key &&
      nowMs < this.cached.expiresAtMs
    ) {
      return {
        ...this.cached.result,
        checks: this.cached.result.checks.map((c) => ({ ...c })),
        blockingIds: [...this.cached.result.blockingIds],
        missingProfileFields: [...this.cached.result.missingProfileFields],
      };
    }

    const result = await runPreRunGate(this.deps, options);
    this.cached = {
      key,
      expiresAtMs: nowMs + this.ttlMs,
      result,
    };
    return result;
  }
}
