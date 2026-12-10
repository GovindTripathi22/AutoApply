import type { NextFunction, Request, Response } from 'express';

export class HttpDomainError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'HttpDomainError';
    this.statusCode = statusCode;
  }
}

export class BadRequestError extends HttpDomainError {
  constructor(message: string) {
    super(message, 400);
    this.name = 'BadRequestError';
  }
}

export class NotFoundError extends HttpDomainError {
  constructor(message: string) {
    super(message, 404);
    this.name = 'NotFoundError';
  }
}

export interface RateLimitRule {
  name: string;
  windowMs: number;
  maxRequests: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Memory-bounded sliding-window rate limiter keyed by client IP + bucket name.
 * Pure & deterministic (supports injectable clock for unit testing).
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxTrackedKeys: number;
  private readonly nowFn: () => number;

  constructor(options?: { maxTrackedKeys?: number; nowFn?: () => number }) {
    this.maxTrackedKeys = options?.maxTrackedKeys ?? 10_000;
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  check(key: string, rule: RateLimitRule): RateLimitCheckResult {
    const now = this.nowFn();
    const cutoff = now - rule.windowMs;
    const bucketKey = `${rule.name}:${key}`;

    if (this.buckets.size >= this.maxTrackedKeys && !this.buckets.has(bucketKey)) {
      this.prune(cutoff);
    }

    const existing = (this.buckets.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
    if (existing.length >= rule.maxRequests) {
      const oldest = existing[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + rule.windowMs - now) / 1000));
      this.buckets.set(bucketKey, existing);
      return {
        allowed: false,
        limit: rule.maxRequests,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    existing.push(now);
    this.buckets.set(bucketKey, existing);
    return {
      allowed: true,
      limit: rule.maxRequests,
      remaining: Math.max(0, rule.maxRequests - existing.length),
      retryAfterSeconds: 0,
    };
  }

  reset(key?: string): void {
    if (!key) {
      this.buckets.clear();
      return;
    }
    for (const k of this.buckets.keys()) {
      if (k.endsWith(`:${key}`)) {
        this.buckets.delete(k);
      }
    }
  }

  private prune(cutoff: number): void {
    for (const [k, list] of this.buckets.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, kept);
      }
    }
    if (this.buckets.size >= this.maxTrackedKeys) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey) this.buckets.delete(firstKey);
    }
  }
}

export const AUTH_RATE_LIMIT: RateLimitRule = {
  name: 'auth',
  windowMs: 15 * 60 * 1000, // 15 minutes
  maxRequests: 15,
};

export const EXPENSIVE_ACTION_RATE_LIMIT: RateLimitRule = {
  name: 'expensive',
  windowMs: 5 * 60 * 1000, // 5 minutes
  maxRequests: 40,
};

export const GLOBAL_API_RATE_LIMIT: RateLimitRule = {
  name: 'api_global',
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 240,
};

export const POLLING_API_RATE_LIMIT: RateLimitRule = {
  name: 'api_polling',
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 600,
};

export const AUTH_RATE_LIMITED_CHANNELS = new Set<string>([
  'auth:login',
  'auth:register',
  'auth:resetPassword',
  'auth:changePassword',
]);

export const EXPENSIVE_IPC_CHANNELS = new Set<string>([
  'documents:generate',
  'discovery:syncNow',
  'apply:startAutonomous',
  'apply:processNext',
  'outreach:sendEmail',
  'outreach:discoverFounders',
  'sequences:start',
  'sequences:approveTouch',
  'sequences:resume',
  'backup:exportZip',
  'resume:parse',
  'slm:draftEmail',
  'llm:generate',
]);

export const POLLING_IPC_CHANNELS = new Set<string>([
  'apply:getAutonomousStatus',
  'apply:listQueue',
  'discovery:getProgress',
  'autopilot:getStatus',
  'autopilot:listTasks',
  'sequences:getStatus',
  'sequences:list',
  'sequences:get',
  'sequences:getLimits',
  'notifications:list',
  'dashboard:getSummary',
  'setup:getStatus',
  'admin:getBrowserPreview',
  'admin:getOverview',
]);

export const SESSION_COOKIE_NAME = 'aa_session';
export const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

/**
 * Extracts client IP strictly from Express's trust-proxy-validated `req.ip`
 * or socket address (never trusting a raw spoofable `x-forwarded-for` header).
 */
export function extractClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function isHttpsRequest(req: Request): boolean {
  return (
    Boolean(req.secure) ||
    String(req.headers['x-forwarded-proto'] ?? '')
      .toLowerCase()
      .split(',')
      .some((p) => p.trim() === 'https')
  );
}

export function buildSessionCookieHeader(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Strict',
    'Path=/',
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

export function isAllowedOrigin(params: {
  origin?: string;
  host?: string;
  forwardedHost?: string;
  appUrl?: string;
}): boolean {
  const origin = (params.origin ?? '').trim();
  if (!origin) {
    // Non-browser / same-origin requests without Origin header are allowed
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  const originHost = parsedOrigin.host.toLowerCase();
  const allowedHosts = new Set<string>();

  if (params.host) {
    allowedHosts.add(params.host.trim().toLowerCase());
  }
  if (params.forwardedHost) {
    for (const h of params.forwardedHost.split(',')) {
      if (h.trim()) allowedHosts.add(h.trim().toLowerCase());
    }
  }
  if (
    params.appUrl &&
    !/^(MY_|YOUR_|CHANGE|REPLACE|<|EXAMPLE_|PLACEHOLDER)/i.test(params.appUrl.trim())
  ) {
    try {
      allowedHosts.add(new URL(params.appUrl).host.toLowerCase());
    } catch {
      // Ignore malformed APP_URL
    }
  }

  return allowedHosts.has(originHost);
}

/**
 * Express middleware setting hardened HTTP security headers compatible with
 * Vite SPA + AI Studio iframe preview (never sets X-Frame-Options: DENY).
 */
export function applySecurityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()'
  );
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // Content Security Policy: blocks arbitrary external script execution and object embeds
  // while supporting React/Tailwind, PDF Blob/iframe preview, and Google Workspace OAuth.
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'self' blob:",
    "form-action 'self'",
    "script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://gmail.googleapis.com",
    "frame-src 'self' blob: data: https://accounts.google.com",
  ].join('; ');
  res.setHeader('Content-Security-Policy', csp);

  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }

  next();
}

const UNIX_INTERNAL_PATH_RE =
  /(^|[\s("'`])(\/(?:home|Users|var|tmp|mnt|app|etc|opt|root|usr|srv|private|Volumes)(?:\/[a-zA-Z0-9._@+-]+)+)/g;
const WINDOWS_INTERNAL_PATH_RE = /[A-Za-z]:\\(?:[^\\\s"']+\\){1,}[^\s"']*/g;

/**
 * Prevents leaking internal filesystem paths, SQLite internals, or raw stack traces
 * to HTTP clients while preserving legitimate http:// and https:// URLs in messages.
 */
export function sanitizeApiErrorMessage(error: unknown, statusCode: number): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'Request failed');

  const withoutPaths = raw
    .replace(UNIX_INTERNAL_PATH_RE, '$1[internal-path]')
    .replace(WINDOWS_INTERNAL_PATH_RE, '[internal-path]')
    .replace(/\s+at\s+\S+\s+\([^)]+\)/g, '')
    .trim();

  if (statusCode >= 500) {
    if (/SQLITE_|drizzle|better-sqlite3|ENOENT|EACCES|EPERM|ETIMEDOUT/i.test(raw)) {
      return 'An internal server error occurred. Please check the server logs and try again.';
    }
    if (withoutPaths.length > 260) {
      return `${withoutPaths.slice(0, 257)}...`;
    }
  }

  return withoutPaths || 'Request failed. Please try again.';
}

export function resolveHttpStatusForError(error: unknown): number {
  if (error instanceof HttpDomainError) {
    return error.statusCode;
  }
  if (
    error &&
    typeof error === 'object' &&
    'statusCode' in error &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number'
  ) {
    return (error as { statusCode: number }).statusCode;
  }
  if (error instanceof Error) {
    if (error.name === 'IpcValidationError' || error.name === 'ZodError') {
      return 400;
    }
    if (/\bnot found\b|\bdoes not exist\b/i.test(error.message)) {
      return 404;
    }
    if (
      /\bprovide\b.+\bor\b|\bcannot be empty\b|\bplaceholder\b|\bunsupported\b|\bmust be\b|\binvalid\b/i.test(
        error.message
      )
    ) {
      return 400;
    }
  }
  return 500;
}
