import path from 'path';
import type { BrowserScrapeFn } from '@autoapply/connectors';
import type { InboxNotificationAlert, PlatformInfo } from '@autoapply/shared';
import { ApplyEngineService, type EmailSendFn } from './apply';
import { AutopilotService } from './autopilot';
import { BackupService } from './backup';
import { createDatabase, type DatabaseContext } from './db/client';
import { DiscoveryService } from './discovery/discoveryService';
import { DiscoveryScheduler } from './discovery/scheduler';
import { DocumentGeneratorService, type HtmlToPdfRenderFn } from './documents';
import { EmbeddingService } from './embeddings';
import { InboxTrackerService } from './inbox';
import { StructuredLogger } from './logger';
import { MatchingEngineService } from './matching/matchingService';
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
  inboxTracker: InboxTrackerService;
  autopilot: AutopilotService;
  backup: BackupService;
  getPlatformInfo: () => PlatformInfo;
  onTrayBackgroundChange?: (enabled: boolean) => void;
  onLaunchAtLoginChange?: (enabled: boolean) => void;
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

  profileVault.ensureDefaultAnswerTemplates();
  autopilot.recoverOnStartupOrWake();

  if (options.startScheduler) {
    scheduler.start();
    inboxTracker.startPolling();
    autopilot.recoverAndStartIfActive();
  }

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
    inboxTracker,
    autopilot,
    backup,
    getPlatformInfo: options.getPlatformInfo,
    onTrayBackgroundChange: options.onTrayBackgroundChange,
    onLaunchAtLoginChange: options.onLaunchAtLoginChange,
  };
}
