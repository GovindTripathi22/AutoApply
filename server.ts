import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { IPC_CONTRACT, type AuthSessionResult, type IpcChannel } from '@autoapply/shared';
import {
  AUTH_RATE_LIMIT,
  AUTH_RATE_LIMITED_CHANNELS,
  EXPENSIVE_ACTION_RATE_LIMIT,
  EXPENSIVE_IPC_CHANNELS,
  GLOBAL_API_RATE_LIMIT,
  POLLING_API_RATE_LIMIT,
  POLLING_IPC_CHANNELS,
  SESSION_COOKIE_NAME,
  SlidingWindowRateLimiter,
  applySecurityHeaders,
  browserPreviewRegistry,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createCoreRuntime,
  detectChromiumAvailability,
  dispatchIpc,
  extractClientIp,
  formatUserLoginId,
  isAllowedOrigin,
  isAuthorizedAdminEmail,
  isHttpsRequest,
  parseCookies,
  resolveHttpStatusForError,
  sanitizeApiErrorMessage,
  type CoreRuntime,
  type RateLimitRule,
} from '@autoapply/core';

export const PROJECT_ROOT = import.meta.dirname;

const PUBLIC_IPC_CHANNELS = new Set<string>([
  'auth:getStatus',
  'auth:register',
  'auth:login',
  'auth:resetPassword',
  'auth:me',
]);

const SESSION_ISSUING_CHANNELS = new Set<string>([
  'auth:register',
  'auth:login',
  'auth:resetPassword',
]);

const ADMIN_ONLY_IPC_CHANNELS = new Set<string>([
  'admin:getOverview',
  'admin:getBrowserPreview',
  'admin:captureBrowserFrame',
  'admin:revokeUserSessions',
  'admin:toggleUserActive',
]);

const OWNER_SENSITIVE_IPC_CHANNELS = new Set<string>([
  'settings:setSecret',
  'backup:exportZip',
  'backup:restoreZip',
]);

const APPLY_ATTRIBUTION_CHANNELS = new Set<string>([
  'apply:enqueue',
  'apply:processNext',
  'apply:startAutonomous',
  'apply:applySingleCustom',
  'apply:approveAndSubmit',
  'applications:updateStatus',
]);

const TOKEN_BOUND_CHANNELS = new Set<string>([
  'auth:me',
  'auth:logout',
  'auth:updateAccount',
  'auth:changePassword',
  ...ADMIN_ONLY_IPC_CHANNELS,
]);

const REQUEST_META_CHANNELS = new Set<string>([
  'auth:register',
  'auth:login',
  'auth:logout',
  ...ADMIN_ONLY_IPC_CHANNELS,
]);

export interface ResolvedServerConfig {
  mode: 'dev' | 'production';
  host: string;
  port: number;
  trustProxy: number;
  dataDir: string;
  distDir: string;
}

export function isHostedEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    env.K_SERVICE ||
      env.CLOUD_RUN_JOB ||
      env.DISABLE_HMR === 'true' ||
      env.AUTOAPPLY_HOSTED === 'true'
  );
}

export function isLoopbackHost(host: string): boolean {
  const clean = host.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

export function resolveServerConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): ResolvedServerConfig {
  let mode: 'dev' | 'production';
  if (argv.includes('--dev')) {
    mode = 'dev';
  } else if (argv.includes('--production') || argv.includes('--prod')) {
    mode = 'production';
  } else {
    mode = env.NODE_ENV === 'production' ? 'production' : 'dev';
  }

  const hosted = isHostedEnvironment(env);

  const parsedPort = Number(env.PORT);
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
      ? parsedPort
      : 3000;

  const host = (env.HOST ?? '').trim() || (hosted ? '0.0.0.0' : '127.0.0.1');

  let trustProxy = hosted ? 1 : 0;
  if (env.TRUST_PROXY !== undefined && env.TRUST_PROXY.trim() !== '') {
    const raw = env.TRUST_PROXY.trim().toLowerCase();
    if (raw === 'false' || raw === '0') {
      trustProxy = 0;
    } else if (raw === 'true') {
      trustProxy = 1;
    } else {
      const hops = Number(raw);
      if (Number.isInteger(hops) && hops >= 0 && hops <= 10) {
        trustProxy = hops;
      }
    }
  }

  const rawDataDir = (env.DATA_DIR ?? '').trim();
  const dataDir = rawDataDir
    ? path.isAbsolute(rawDataDir)
      ? rawDataDir
      : path.resolve(PROJECT_ROOT, rawDataDir)
    : path.resolve(PROJECT_ROOT, 'data');

  const distDir = path.resolve(PROJECT_ROOT, 'dist');

  return { mode, host, port, trustProxy, dataDir, distDir };
}

function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

function extractSessionToken(req: express.Request): string | null {
  const bearer = extractBearerToken(req.headers.authorization);
  if (bearer) return bearer;
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  return cookieToken && cookieToken.length > 0 ? cookieToken : null;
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

export interface CreatedServerApp {
  app: express.Express;
  runtime: CoreRuntime;
  rateLimiter: SlidingWindowRateLimiter;
  config: ResolvedServerConfig;
}

export function createServerApp(options?: {
  config?: Partial<ResolvedServerConfig>;
  runtime?: CoreRuntime;
  startScheduler?: boolean;
}): CreatedServerApp {
  const baseConfig = resolveServerConfig();
  const config: ResolvedServerConfig = {
    ...baseConfig,
    ...(options?.config ?? {}),
  };

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy > 0) {
    app.set('trust proxy', config.trustProxy);
  } else {
    app.set('trust proxy', false);
  }
  app.use(applySecurityHeaders);
  // 16mb accommodates up to 10 MB PDF/DOCX uploads encoded as base64 JSON payloads
  app.use(express.json({ limit: '16mb' }));

  const rateLimiter = new SlidingWindowRateLimiter();

  const dbPath = path.join(config.dataDir, 'autoapply.db');
  const logPath = path.join(config.dataDir, 'logs', 'autoapply.log');
  const vaultKeyPath = path.join(config.dataDir, '.vault.key');

  const runtime =
    options?.runtime ??
    createCoreRuntime({
      dbPath,
      logPath,
      vaultKeyPath,
      startScheduler: options?.startScheduler ?? true,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: process.platform,
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

  runtime.logger.info('server', 'AutoApply runtime initialized', {
    mode: config.mode,
    host: config.host,
    port: config.port,
    trustProxy: config.trustProxy,
    dbPath: runtime.dbCtx.dbPath,
    logPath,
    migrationsFolder: runtime.dbCtx.migrationsFolder,
    activeProvider: runtime.settingsStore.getSettings().activeProvider,
  });

  app.get('/api/health', async (_req, res) => {
    const browser = await detectChromiumAvailability();
    const settings = runtime.settingsStore.getSettings();
    const secrets = runtime.settingsStore.getSecretStatus();
    const providerConfigured =
      settings.activeProvider === 'gemini'
        ? secrets.geminiKeyConfigured
        : settings.activeProvider === 'groq'
          ? secrets.groqKeyConfigured
          : Boolean(settings.ollamaBaseUrl);

    const emailConfigured =
      Boolean(settings.smtpHost && settings.smtpUser && secrets.smtpPasswordConfigured) ||
      Boolean(secrets.gmailTokenConfigured);

    res.json({
      ok: true,
      runtime: 'web',
      mode: config.mode,
      database: {
        ok: true,
        path: runtime.dbCtx.dbPath,
      },
      browser: {
        available: browser.available,
        channel: browser.channel,
        ...(browser.error ? { error: browser.error } : {}),
      },
      provider: {
        active: settings.activeProvider,
        configured: providerConfigured,
      },
      email: {
        transport: settings.emailTransport,
        configured: emailConfigured,
      },
    });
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
    const clientIp = extractClientIp(req);

    // Polling channels use a higher-budget polling bucket; all other channels use the global API bucket
    const baseRule = POLLING_IPC_CHANNELS.has(channel)
      ? POLLING_API_RATE_LIMIT
      : GLOBAL_API_RATE_LIMIT;
    if (!enforceRateLimit(rateLimiter, clientIp, baseRule, res)) {
      return;
    }

    if (!channel || !validChannels.has(channel)) {
      res.status(404).json({ ok: false, error: `Unknown IPC channel: ${channel || '(empty)'}` });
      return;
    }

    if (AUTH_RATE_LIMITED_CHANNELS.has(channel)) {
      if (!enforceRateLimit(rateLimiter, clientIp, AUTH_RATE_LIMIT, res)) {
        return;
      }
    } else if (EXPENSIVE_IPC_CHANNELS.has(channel)) {
      if (!enforceRateLimit(rateLimiter, clientIp, EXPENSIVE_ACTION_RATE_LIMIT, res)) {
        return;
      }
    }

    const sessionToken = extractSessionToken(req);
    const userAgent =
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
    let requestInput = rawInput;
    let authenticatedUser: ReturnType<CoreRuntime['auth']['verifySession']> = null;

    if (!PUBLIC_IPC_CHANNELS.has(channel)) {
      authenticatedUser = runtime.auth.verifySession(sessionToken);
      if (!authenticatedUser) {
        res.status(401).json({ ok: false, error: 'Please sign in to continue.' });
        return;
      }

      if (authenticatedUser.isSuspended && !isAuthorizedAdminEmail(authenticatedUser.email)) {
        res.status(403).json({
          ok: false,
          error: 'This account has been deactivated by the administrator.',
        });
        return;
      }

      if (ADMIN_ONLY_IPC_CHANNELS.has(channel)) {
        if (!isAuthorizedAdminEmail(authenticatedUser.email)) {
          runtime.auth.recordLoginEvent({
            userId: authenticatedUser.id,
            loginId: authenticatedUser.loginId || formatUserLoginId(authenticatedUser.id),
            email: authenticatedUser.email,
            fullName: authenticatedUser.fullName,
            eventType: 'access_denied',
            ipAddress: clientIp,
            userAgent,
          });
          res.status(403).json({
            ok: false,
            error: 'Admin console access is strictly restricted to the authorized administrator account.',
          });
          return;
        }
      } else if (
        OWNER_SENSITIVE_IPC_CHANNELS.has(channel) &&
        authenticatedUser.role !== 'owner' &&
        !isAuthorizedAdminEmail(authenticatedUser.email)
      ) {
        res.status(403).json({
          ok: false,
          error: 'This action is restricted to the workspace owner or administrator.',
        });
        return;
      }

      runtime.auth.touchSessionActivity(sessionToken, {
        ipAddress: clientIp,
        userAgent,
      });

      if (APPLY_ATTRIBUTION_CHANNELS.has(channel)) {
        browserPreviewRegistry.setAgentContext({
          currentUserEmail: authenticatedUser.email,
        });
      }
    }

    if (TOKEN_BOUND_CHANNELS.has(channel) || REQUEST_META_CHANNELS.has(channel)) {
      const baseObj =
        requestInput && typeof requestInput === 'object' && !Array.isArray(requestInput)
          ? (requestInput as Record<string, unknown>)
          : {};
      requestInput = {
        ...baseObj,
        ...(TOKEN_BOUND_CHANNELS.has(channel) ? { token: sessionToken ?? undefined } : {}),
        ...(REQUEST_META_CHANNELS.has(channel)
          ? { _ipAddress: clientIp, _userAgent: userAgent }
          : {}),
        ...(channel === 'admin:captureBrowserFrame'
          ? { _localFallbackUrl: `http://127.0.0.1:${config.port}` }
          : {}),
      };
    }

    try {
      const result = await dispatchIpc(runtime, channel as IpcChannel, requestInput);
      const secureCookie = isHttpsRequest(req);

      // Stamp active user attribution on newly created applications & apply_queue rows
      if (authenticatedUser && APPLY_ATTRIBUTION_CHANNELS.has(channel)) {
        try {
          runtime.dbCtx.sqlite
            .prepare('UPDATE applications SET user_id = ? WHERE user_id IS NULL')
            .run(authenticatedUser.id);
          runtime.dbCtx.sqlite
            .prepare('UPDATE apply_queue SET user_id = ? WHERE user_id IS NULL')
            .run(authenticatedUser.id);
        } catch {
          // Ignore optional attribution errors
        }
      }

      if (SESSION_ISSUING_CHANNELS.has(channel) && result && typeof result === 'object') {
        const sessionRes = result as Partial<AuthSessionResult>;
        if (typeof sessionRes.token === 'string' && sessionRes.token.length >= 16) {
          res.setHeader('Set-Cookie', buildSessionCookieHeader(sessionRes.token, secureCookie));
        }
      } else if (channel === 'auth:logout') {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeader(secureCookie));
      } else if (channel === 'auth:me' && result && typeof result === 'object') {
        const me = result as { user?: { isSuspended?: boolean; isAdmin?: boolean } | null };
        if (me.user && me.user.isSuspended && !me.user.isAdmin) {
          res.json({ ok: true, data: { user: null } });
          return;
        }
      }

      res.json({ ok: true, data: result ?? null });
    } catch (error) {
      const status = resolveHttpStatusForError(error);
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

  // Ensure JSON parse or payload-too-large middleware errors on /api/* always return JSON instead of HTML
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const errObj = err as { status?: number; statusCode?: number; type?: string } | null;
      const status =
        errObj?.type === 'entity.too.large'
          ? 413
          : typeof errObj?.status === 'number'
            ? errObj.status
            : typeof errObj?.statusCode === 'number'
              ? errObj.statusCode
              : 400;
      const safeMessage =
        status === 413
          ? 'Uploaded file is too large. Please keep resume files under 10 MB.'
          : sanitizeApiErrorMessage(err, status);
      res.status(status).json({ ok: false, error: safeMessage });
    }
  );

  return { app, runtime, rateLimiter, config };
}

export async function startServer() {
  const { app, runtime, config } = createServerApp();

  if (config.mode === 'dev') {
    const vite = await createViteServer({
      root: PROJECT_ROOT,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const indexHtmlPath = path.join(config.distDir, 'index.html');
    if (!fs.existsSync(indexHtmlPath)) {
      console.error(
        `Production build missing: ${indexHtmlPath} does not exist.\nRun "npm run build" first (or use "npm run dev" for development).`
      );
      await runtime.shutdown();
      process.exit(1);
    }
    app.use(express.static(config.distDir));
    app.get('*', (_req, res) => {
      res.sendFile(indexHtmlPath);
    });
  }

  // Loud startup warning if bound on a non-loopback interface before owner registration without OWNER_SETUP_CODE
  const authStatus = runtime.auth.getStatus();
  if (!isLoopbackHost(config.host) && !authStatus.hasUsers && !authStatus.setupCodeRequired) {
    console.warn(
      '[SECURITY WARNING] AutoApply is listening on a non-loopback address (' +
        config.host +
        ') with no owner account yet and no OWNER_SETUP_CODE set. Create your owner account immediately or set OWNER_SETUP_CODE in your environment.'
    );
  }

  const server = app.listen(config.port, config.host, () => {
    const displayHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
    console.log(
      `AutoApply (${config.mode}) listening on http://${displayHost}:${config.port} [bind=${config.host}, trustProxy=${config.trustProxy}, db=${runtime.dbCtx.dbPath}]`
    );
  });

  let shuttingDown = false;
  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down AutoApply gracefully...`);
    server.close();
    await runtime.shutdown();
    process.exit(0);
  };

  process.once('SIGINT', () => void handleShutdown('SIGINT'));
  process.once('SIGTERM', () => void handleShutdown('SIGTERM'));

  return { app, server, runtime, config };
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start AutoApply server:', err);
    process.exit(1);
  });
}
