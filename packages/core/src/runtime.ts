import path from 'path';
import { closeAllManagedBrowsers, type BrowserScrapeFn } from '@autoapply/connectors';
import type { InboxNotificationAlert, PlatformInfo } from '@autoapply/shared';
import { ApplyEngineService, PlatformAuthService, type EmailSendFn } from './apply';
import { AuthService } from './auth/authService';
import { AutopilotService } from './autopilot';
import { BackupService } from './backup';
import { createDatabase, type DatabaseContext } from './db/client';
import { DiscoveryService } from './discovery/discoveryService';
import { DiscoveryScheduler } from './discovery/scheduler';
import { DocumentGeneratorService, type HtmlToPdfRenderFn } from './documents';
import { EmbeddingService } from './embeddings';
import { InboxTrackerService } from './inbox';
import { LocalSlmService } from './llm';
import { StructuredLogger } from './logger';
import { MatchingEngineService } from './matching/matchingService';
import { FounderOutreachService } from './outreach';
import { AuditAndRateLimiter } from './rateLimiter';
import { LocalAesSecretEncryptor, SettingsStore, type SecretEncryptor } from './settings';
import { ProfileVaultService } from './vault/profileService';
import { ProjectVaultService } from './vault/projectService';

export interface CoreRuntime {
  dbCtx: DatabaseContext;
  logger: StructuredLogger;
  settingsStore: SettingsStore;
  rateLimiter: AuditAndRateLimiter;
  embeddings: EmbeddingService;
  profileVault: ProfileVaultService;
  projectVault: ProjectVaultService;
  matchingEngine: MatchingEngineService;
  discoveryService: DiscoveryService;
  scheduler: DiscoveryScheduler;
  documentGenerator: DocumentGeneratorService;
  applyEngine: ApplyEngineService;
  platformAuth: PlatformAuthService;
  founderOutreach: FounderOutreachService;
  inboxTracker: InboxTrackerService;
  autopilot: AutopilotService;
  backup: BackupService;
  slm: LocalSlmService;
  auth: AuthService;
  getPlatformInfo: () => PlatformInfo;
  onTrayBackgroundChange?: (enabled: boolean) => void;
  onLaunchAtLoginChange?: (enabled: boolean) => void;
  shutdown: () => Promise<void>;
}

export function createCoreRuntime(options: {
  dbPath: string;
  logPath: string;
  vaultKeyPath?: string;
  documentsRootDir?: string;
  screenshotsRootDir?: string;
  encryptor?: SecretEncryptor;
  fetchFn?: typeof fetch;
  browserScrapeFn?: BrowserScrapeFn;
  renderPdfFn?: HtmlToPdfRenderFn;
  sendEmailFn?: EmailSendFn;
  onNativeNotification?: (alert: InboxNotificationAlert) => void;
  startScheduler?: boolean;
  getPlatformInfo: () => PlatformInfo;
  onTrayBackgroundChange?: (enabled: boolean) => void;
  onLaunchAtLoginChange?: (enabled: boolean) => void;
}): CoreRuntime {
  const logger = new StructuredLogger(options.logPath);
  const dbCtx = createDatabase(options.dbPath);
  const encryptor = options.encryptor ?? new LocalAesSecretEncryptor(options.vaultKeyPath);
  const settingsStore = new SettingsStore({ db: dbCtx.db, encryptor, logger });
  const rateLimiter = new AuditAndRateLimiter({ db: dbCtx.db, logger });
  const embeddings = new EmbeddingService({ db: dbCtx.db, settingsStore, logger });
  const profileVault = new ProfileVaultService({ db: dbCtx.db, embeddings, logger });
  const projectVault = new ProjectVaultService({ db: dbCtx.db, embeddings, logger });

  const matchingEngine = new MatchingEngineService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    projectVault,
    rateLimiter,
    logger,
  });

  const discoveryService = new DiscoveryService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    rateLimiter,
    matchingEngine,
    logger,
    browserScrapeFn: options.browserScrapeFn,
    fetchFn: options.fetchFn,
  });

  const scheduler = new DiscoveryScheduler({
    discoveryService,
    settingsStore,
    logger,
  });

  const resolvedDocsDir =
    options.documentsRootDir ??
    (options.dbPath === ':memory:'
      ? path.join(path.dirname(options.logPath), 'documents')
      : path.join(path.dirname(options.dbPath), 'documents'));

  const resolvedScreenshotsDir =
    options.screenshotsRootDir ??
    (options.dbPath === ':memory:'
      ? path.join(path.dirname(options.logPath), 'screenshots')
      : path.join(path.dirname(options.dbPath), 'screenshots'));

  const documentGenerator = new DocumentGeneratorService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    projectVault,
    matchingEngine,
    rateLimiter,
    documentsRootDir: resolvedDocsDir,
    renderPdfFn: options.renderPdfFn,
    fetchFn: options.fetchFn,
    logger,
  });

  const applyEngine = new ApplyEngineService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    projectVault,
    discoveryService,
    documentGenerator,
    rateLimiter,
    screenshotsDir: resolvedScreenshotsDir,
    sendEmailFn: options.sendEmailFn,
    logger,
  });

  const platformAuth = new PlatformAuthService({
    db: dbCtx.db,
    settingsStore,
    discoveryService,
    rateLimiter,
    logger,
  });

  const founderOutreach = new FounderOutreachService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    projectVault,
    discoveryService,
    matchingEngine,
    rateLimiter,
    logger,
    sendEmailFn: options.sendEmailFn,
  });

  const inboxTracker = new InboxTrackerService({
    db: dbCtx.db,
    settingsStore,
    profileVault,
    documentGenerator,
    rateLimiter,
    logger,
    fetchFn: options.fetchFn,
    sendEmailFn: options.sendEmailFn,
    onNativeNotification: options.onNativeNotification,
  });

  const autopilot = new AutopilotService({
    db: dbCtx.db,
    settingsStore,
    discoveryService,
    matchingEngine,
    documentGenerator,
    applyEngine,
    inboxTracker,
    rateLimiter,
    logger,
    onNativeNotification: options.onNativeNotification,
  });

  const backup = new BackupService({
    dbCtx,
    settingsStore,
    rateLimiter,
    documentsRootDir: resolvedDocsDir,
    logger,
  });

  const slm = new LocalSlmService({
    settingsStore,
    profileVault,
    projectVault,
    logger,
    fetchFn: options.fetchFn,
  });

  const auth = new AuthService({
    db: dbCtx.db,
    profileVault,
    logger,
  });

  profileVault.ensureDefaultAnswerTemplates();
  autopilot.recoverOnStartupOrWake();

  if (options.startScheduler) {
    scheduler.start();
    inboxTracker.startPolling();
    autopilot.recoverAndStartIfActive();
  }

  let closed = false;
  const shutdown = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      scheduler.stop();
    } catch (err) {
      logger.warn('runtime', 'Error stopping discovery scheduler during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      inboxTracker.stopPolling();
    } catch (err) {
      logger.warn('runtime', 'Error stopping inbox poller during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      autopilot.stop();
    } catch (err) {
      logger.warn('runtime', 'Error stopping autopilot during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      applyEngine.stopAutonomous();
    } catch (err) {
      logger.warn('runtime', 'Error stopping autonomous apply during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    await platformAuth.closeActiveLoginBrowser();
    await closeAllManagedBrowsers();
    try {
      dbCtx.close();
    } catch (err) {
      logger.warn('runtime', 'Error closing SQLite database during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
    dbCtx,
    logger,
    settingsStore,
    rateLimiter,
    embeddings,
    profileVault,
    projectVault,
    matchingEngine,
    discoveryService,
    scheduler,
    documentGenerator,
    applyEngine,
    platformAuth,
    founderOutreach,
    inboxTracker,
    autopilot,
    backup,
    slm,
    auth,
    getPlatformInfo: options.getPlatformInfo,
    onTrayBackgroundChange: options.onTrayBackgroundChange,
    onLaunchAtLoginChange: options.onLaunchAtLoginChange,
    shutdown,
  };
}
