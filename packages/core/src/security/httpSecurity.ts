import type { NextFunction, Request, Response } from 'express';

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
  'backup:exportZip',
  'resume:parse',
  'slm:draftEmail',
  'llm:generate',
]);

export function extractClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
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
  if (params.appUrl) {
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

  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] ?? '')
      .toLowerCase()
      .includes('https');
  if (isHttps) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // Content Security Policy: blocks arbitrary external script execution and object embeds
  // while supporting React/Tailwind, PDF Blob/iframe preview, and Google Workspace OAuth.
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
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

/**
 * Prevents leaking internal filesystem paths, SQLite internals, or raw stack traces
 * to HTTP clients on unexpected 5xx server failures.
 */
export function sanitizeApiErrorMessage(error: unknown, statusCode: number): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'Request failed');

  // Keep user-facing 4xx validation / auth errors readable, still stripping filesystem paths
  const withoutPaths = raw
    .replace(/(?:\/[a-zA-Z0-9._-]+){3,}/g, '[internal-path]')
    .replace(/[A-Za-z]:\\(?:[^\\\s]+\\){2,}[^\s]*/g, '[internal-path]')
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
