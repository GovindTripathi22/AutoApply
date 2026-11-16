import 'dotenv/config';
import path from 'path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { IPC_CONTRACT, type IpcChannel } from '@autoapply/shared';
import {
  IpcValidationError,
  createCoreRuntime,
  dispatchIpc,
} from '@autoapply/core';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '15mb' }));

  const dataDir = path.resolve(process.cwd(), 'data');
  const dbPath = path.join(dataDir, 'autoapply.db');
  const logPath = path.join(dataDir, 'logs', 'autoapply.log');
  const vaultKeyPath = path.join(dataDir, '.vault.key');

  const runtime = createCoreRuntime({
    dbPath,
    logPath,
    vaultKeyPath,
    startScheduler: true,
    getPlatformInfo: () => ({
      runtime: 'web',
      platform: process.platform,
      traySupported: false,
      safeStorageAvailable: false,
    }),
  });

  runtime.logger.info('server', 'AutoApply Phase 2 & 3 runtime initialized', {
    dbPath,
    logPath,
    migrationsFolder: runtime.dbCtx.migrationsFolder,
    activeProvider: runtime.settingsStore.getSettings().activeProvider,
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, runtime: 'web', dbPath });
  });

  const validChannels = new Set<string>(Object.keys(IPC_CONTRACT));

  app.post('/api/ipc/:channel', async (req, res) => {
    const channel = req.params.channel;
    if (!validChannels.has(channel)) {
      res.status(404).json({ error: `Unknown IPC channel: ${channel}` });
      return;
    }

    try {
      const result = await dispatchIpc(runtime, channel as IpcChannel, req.body?.input);
      res.json({ ok: true, data: result });
    } catch (error) {
      const status = error instanceof IpcValidationError ? 400 : 500;
      const message = error instanceof Error ? error.message : String(error);
      runtime.logger.error('ipc-http', `Channel ${channel} failed`, { message });
      res.status(status).json({ ok: false, error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoApply server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AutoApply server:', err);
  process.exit(1);
});
