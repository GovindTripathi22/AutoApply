import 'dotenv/config';
import path from 'path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { IPC_CONTRACT, type IpcChannel } from '@autoapply/shared';
import {
  AUTH_RATE_LIMIT,
  AUTH_RATE_LIMITED_CHANNELS,
  AuthError,
  EXPENSIVE_ACTION_RATE_LIMIT,
  EXPENSIVE_IPC_CHANNELS,
  GLOBAL_API_RATE_LIMIT,
  IpcValidationError,
  SlidingWindowRateLimiter,
  applySecurityHeaders,
  createCoreRuntime,
  dispatchIpc,
  extractClientIp,
  isAllowedOrigin,
  sanitizeApiErrorMessage,
  type RateLimitRule,
} from '@autoapply/core';

const PUBLIC_IPC_CHANNELS = new Set<string>([
  'auth:getStatus',
  'auth:register',
  'auth:login',
  'auth:resetPassword',
]);

const TOKEN_BOUND_CHANNELS = new Set<string>([
  'auth:me',
  'auth:logout',
  'auth:updateAccount',
  'auth:changePassword',
]);

function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

function enforceRateLimit(
  limiter: SlidingWindowRateLimiter,
  clientIp: string,
  rule: RateLimitRule,
  res: express.Response
): boolean {
  const verdict = limiter.check(clientIp, rule);
  res.setHeader('X-RateLimit-Limit', String(verdict.limit));
  res.setHeader('X-RateLimit-Remaining', String(verdict.remaining));
  if (!verdict.allowed) {
    res.setHeader('Retry-After', String(verdict.retryAfterSeconds));
    res.status(429).json({
      ok: false,
      error: `Too many requests. Please wait ${verdict.retryAfterSeconds} seconds before trying again.`,
    });
    return false;
  }
  return true;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(applySecurityHeaders);
  app.use(express.json({ limit: '10mb' }));

  const rateLimiter = new SlidingWindowRateLimiter();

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

  runtime.logger.info('server', 'AutoApply runtime initialized', {
    dbPath,
    logPath,
    migrationsFolder: runtime.dbCtx.migrationsFolder,
    activeProvider: runtime.settingsStore.getSettings().activeProvider,
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, runtime: 'web' });
  });

  // Global API IP rate limiting
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const clientIp = extractClientIp(req);
    if (!enforceRateLimit(rateLimiter, clientIp, GLOBAL_API_RATE_LIMIT, res)) {
      return;
    }
    next();
  });

  const validChannels = new Set<string>(Object.keys(IPC_CONTRACT));

  const handleIpcRequest = async (
    channelRaw: unknown,
    rawInput: unknown,
    req: express.Request,
    res: express.Response
  ) => {
    // Reject cross-origin browser requests to protect against CSRF / cross-site probing
    const originAllowed = isAllowedOrigin({
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      host: typeof req.headers.host === 'string' ? req.headers.host : undefined,
      forwardedHost:
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host']
          : undefined,
      appUrl: process.env.APP_URL,
    });
    if (!originAllowed) {
      res.status(403).json({
        ok: false,
        error: 'Cross-origin API requests are not permitted.',
      });
      return;
    }

    const channel = typeof channelRaw === 'string' ? channelRaw.trim() : '';
    if (!channel || !validChannels.has(channel)) {
      res.status(404).json({ ok: false, error: `Unknown IPC channel: ${channel || '(empty)'}` });
      return;
    }

    const clientIp = extractClientIp(req);
    if (AUTH_RATE_LIMITED_CHANNELS.has(channel)) {
      if (!enforceRateLimit(rateLimiter, clientIp, AUTH_RATE_LIMIT, res)) {
        return;
      }
    } else if (EXPENSIVE_IPC_CHANNELS.has(channel)) {
      if (!enforceRateLimit(rateLimiter, clientIp, EXPENSIVE_ACTION_RATE_LIMIT, res)) {
        return;
      }
    }

    const bearerToken = extractBearerToken(req.headers.authorization);
    let requestInput = rawInput;

    if (!PUBLIC_IPC_CHANNELS.has(channel)) {
      const authenticatedUser = runtime.auth.verifySession(bearerToken);
      if (!authenticatedUser) {
        res.status(401).json({ ok: false, error: 'Please sign in to continue.' });
        return;
      }
      if (authenticatedUser.role !== 'owner') {
        res.status(403).json({
          ok: false,
          error: 'Workspace access is restricted to the owner account.',
        });
        return;
      }
      if (TOKEN_BOUND_CHANNELS.has(channel)) {
        const baseObj =
          requestInput && typeof requestInput === 'object' && !Array.isArray(requestInput)
            ? (requestInput as Record<string, unknown>)
            : {};
        requestInput = { ...baseObj, token: bearerToken };
      }
    }

    try {
      const result = await dispatchIpc(runtime, channel as IpcChannel, requestInput);
      res.json({ ok: true, data: result });
    } catch (error) {
      const status =
        error instanceof AuthError
          ? error.statusCode
          : error instanceof IpcValidationError
            ? 400
            : 500;
      const rawMessage = error instanceof Error ? error.message : String(error);
      runtime.logger.error('ipc-http', `Channel ${channel} failed`, {
        message: rawMessage,
        status,
      });
      const safeMessage = sanitizeApiErrorMessage(error, status);
      res.status(status).json({ ok: false, error: safeMessage });
    }
  };

  // Primary clean IPC endpoint (no colons or %3A in URL path)
  app.post('/api/ipc', async (req, res) => {
    await handleIpcRequest(req.body?.channel, req.body?.input, req, res);
  });

  // Backward-compatible parameterized IPC endpoint
  app.post('/api/ipc/:channel', async (req, res) => {
    await handleIpcRequest(req.params.channel, req.body?.input, req, res);
  });

  // Ensure unmatched /api/* routes always return JSON instead of falling through to SPA HTML
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      ok: false,
      error: `API route not found: ${req.method} ${req.path}`,
    });
  });

  // Ensure JSON parse or middleware errors on /api/* always return JSON instead of HTML
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const safeMessage = sanitizeApiErrorMessage(err, 400);
      res.status(400).json({ ok: false, error: safeMessage });
    }
  );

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

