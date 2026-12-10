import crypto from 'crypto';
import type { AdminUserActivityState } from '@autoapply/shared';

export const DEFAULT_ADMIN_EMAIL = 'govindtripathi662@gmail.com';
export const ACTIVE_USER_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export function normalizeEmail(email?: string | null): string {
  return (email ?? '').trim().toLowerCase();
}

export function getAuthorizedAdminEmail(): string {
  const configured = normalizeEmail(process.env.ADMIN_EMAIL);
  return configured.length > 0 ? configured : DEFAULT_ADMIN_EMAIL;
}

/**
 * Constant-time comparison against the authorized administrator Gmail address.
 * Never trusts client-supplied role/isAdmin flags.
 */
export function isAuthorizedAdminEmail(email?: string | null): boolean {
  const candidate = normalizeEmail(email);
  const authorized = getAuthorizedAdminEmail();
  if (!candidate || !authorized) return false;
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  const authorizedHash = crypto.createHash('sha256').update(authorized).digest();
  return crypto.timingSafeEqual(candidateHash, authorizedHash);
}

export function formatUserLoginId(userId: number): string {
  const safeId = Math.max(1, Math.floor(userId));
  return `USR-${String(safeId).padStart(4, '0')}`;
}

export function generateSessionLoginId(): string {
  return `LGN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function classifyUserActivityState(params: {
  isSuspended: boolean;
  activeSessionsCount: number;
  lastActiveAt: string | null;
  lastLoginAt: string | null;
  nowMs?: number;
}): AdminUserActivityState {
  if (params.isSuspended) return 'suspended';
  if (params.activeSessionsCount <= 0) return 'offline';

  const now = params.nowMs ?? Date.now();
  const lastSeenIso = params.lastActiveAt || params.lastLoginAt;
  if (!lastSeenIso) return 'idle';
  const lastSeenMs = Date.parse(lastSeenIso);
  if (Number.isNaN(lastSeenMs)) return 'idle';

  return now - lastSeenMs <= ACTIVE_USER_WINDOW_MS ? 'active' : 'idle';
}
