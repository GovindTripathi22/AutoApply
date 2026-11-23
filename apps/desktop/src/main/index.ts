import path from 'path';
import { app, BrowserWindow, ipcMain, Notification, powerMonitor, shell } from 'electron';
import { IPC_CONTRACT, sanitizeExternalHref, type IpcChannel } from '@autoapply/shared';
import {
  createCoreRuntime,
  dispatchIpc,
  type CoreRuntime,
} from '@autoapply/core';
import { ElectronSafeStorageEncryptor } from './safeStorageVault';
import { createSystemTray, type TrayController } from './tray';

let mainWindow: BrowserWindow | null = null;
let trayController: TrayController | null = null;
let isQuitting = false;
let coreRuntime: CoreRuntime | null = null;

function createWindow(runtime: CoreRuntime): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: 'AutoApply',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL || 'http://localhost:3000';
  const allowedDevOrigin = (() => {
    try {
      return new URL(devUrl).origin;
    } catch {
      return 'http://localhost:3000';
    }
  })();

  // Prevent the privileged renderer window from ever navigating to external untrusted pages
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const urlStr = typeof targetUrl === 'string' ? targetUrl : '';
    const isAllowed =
      urlStr.startsWith('file://') ||
      (process.env.NODE_ENV === 'development' && urlStr.startsWith(allowedDevOrigin));
    if (!isAllowed) {
      (event as { preventDefault: () => void }).preventDefault();
      const safeHref = sanitizeExternalHref(urlStr, { allowMailto: true });
      if (safeHref) {
        void shell.openExternal(safeHref);
      }
    }
  });

  // Deny in-app popups; route safe external http/https/mailto links to the OS browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safeHref = sanitizeExternalHref(url, { allowMailto: true });
    if (safeHref) {
      void shell.openExternal(safeHref);
    }
    return { action: 'deny' };
  });

  win.on('close', (event) => {
    const settings = runtime.settingsStore.getSettings();
    if (!isQuitting && settings.runInBackgroundTray && settings.minimizeToTrayOnClose) {
      (event as { preventDefault: () => void }).preventDefault();
      win.hide();
      runtime.logger.info('tray', 'Window hidden to system tray (run in background enabled)');
    }
  });

  if (process.env.NODE_ENV === 'development') {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  return win;
}

function registerIpcHandlers(runtime: CoreRuntime): void {
  const channels = Object.keys(IPC_CONTRACT) as IpcChannel[];
  for (const channel of channels) {
    ipcMain.handle(channel, async (_event, payload) => {
      return dispatchIpc(runtime, channel, payload);
    });
  }
}

async function bootstrap(): Promise<void> {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }

  await app.whenReady();

  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'autoapply.db');
  const logPath = path.join(userDataDir, 'logs', 'autoapply.log');
  const keyPath = path.join(userDataDir, '.vault.key');
  const encryptor = new ElectronSafeStorageEncryptor(keyPath);

  const runtime = createCoreRuntime({
    dbPath,
    logPath,
    vaultKeyPath: keyPath,
    encryptor,
    startScheduler: true,
    onNativeNotification: (alert) => {
      if (Notification.isSupported()) {
        new Notification({
          title: alert.title,
          body: alert.body,
        }).show();
      }
    },
    getPlatformInfo: () => ({
      runtime: 'electron',
      platform: process.platform,
      traySupported: true,
      safeStorageAvailable: encryptor.isAvailable(),
    }),
    onTrayBackgroundChange: (enabled) => {
      trayController?.setRunInBackground(enabled);
    },
    onLaunchAtLoginChange: (enabled) => {
      try {
        app.setLoginItemSettings?.({ openAtLogin: enabled });
        runtime.logger.info('desktop', `Launch at login set to ${enabled}`);
      } catch (err) {
        runtime.logger.warn('desktop', 'Unable to update login item settings', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  });
  coreRuntime = runtime;

  registerIpcHandlers(runtime);
  mainWindow = createWindow(runtime);

  const initialSettings = runtime.settingsStore.getSettings();
  try {
    app.setLoginItemSettings?.({ openAtLogin: initialSettings.launchAtLogin });
  } catch {
    // Ignore on unsupported Linux desktop environments
  }

  powerMonitor.on('resume', () => {
    runtime.autopilot.handleSystemWake();
  });

  trayController = createSystemTray({
    getWindow: () => mainWindow,
    initialRunInBackground: initialSettings.runInBackgroundTray,
    onToggleRunInBackground: (enabled) => {
      runtime.settingsStore.updateSettings({ runInBackgroundTray: enabled });
      runtime.logger.info('tray', `Run in background toggled to ${enabled}`);
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  runtime.logger.info('desktop', 'AutoApply Electron main process initialized', {
    dbPath,
    safeStorageAvailable: encryptor.isAvailable(),
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  coreRuntime?.scheduler.stop();
  coreRuntime?.inboxTracker.stopPolling();
  coreRuntime?.autopilot.stopPollingTimer();
  trayController?.destroy();
  coreRuntime?.dbCtx.close();
});

app.on('window-all-closed', () => {
  const runInBg = coreRuntime?.settingsStore.getSettings().runInBackgroundTray ?? false;
  if (!runInBg && process.platform !== 'darwin') {
    app.quit();
  }
});

void bootstrap();
