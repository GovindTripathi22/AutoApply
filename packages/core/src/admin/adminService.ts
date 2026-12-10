import type Database from 'better-sqlite3';
import type {
  AdminBrowserFrameRecord,
  AdminBrowserPreviewSnapshot,
  AdminLoginEventRecord,
  AdminLoginEventType,
  AdminOverviewSnapshot,
  AdminUserApplicationSummary,
  AdminUserRecord,
  ApplyStepScreenshot,
  AuthUser,
} from '@autoapply/shared';
import { detectChromiumAvailability } from '@autoapply/connectors';
import type { ApplyEngineService } from '../apply';
import { AuthError, type AuthService } from '../auth/authService';
import {
  classifyUserActivityState,
  formatUserLoginId,
  getAuthorizedAdminEmail,
  isAuthorizedAdminEmail,
} from '../auth/adminGuard';
import type { StructuredLogger } from '../logger';
import {
  browserPreviewRegistry,
  captureAdminLiveBrowserFrame,
  readConfinedScreenshotDataUrl,
} from './browserPreviewRegistry';

interface RawUserRow {
  id: number;
  login_id: string | null;
  email: string;
  full_name: string;
  role: string;
  is_suspended: number;
  last_login_at: string | null;
  last_active_at: string | null;
  created_at: string;
}

interface RawSessionCountRow {
  user_id: number;
  cnt: number;
}

interface RawLoginEventRow {
  id: number;
  user_id: number | null;
  login_id: string;
  email: string;
  full_name: string;
  event_type: string;
  ip_address: string;
  user_agent: string;
  created_at: string;
}

interface RawAppRow {
  id: number;
  job_id: number;
  user_id: number | null;
  status: string;
  submitted_at: string | null;
  updated_at: string;
  company: string;
  title: string;
  source: string;
  apply_url: string;
  url: string;
  ats_score: number | null;
}

interface RawQueueRow {
  id: number;
  job_id: number;
  user_id: number | null;
  status: string;
  screenshots_json: string;
  updated_at: string;
  company: string | null;
  title: string | null;
  apply_url: string | null;
}

const VALID_EVENT_TYPES = new Set<AdminLoginEventType>([
  'login',
  'register',
  'logout',
  'password_reset',
  'session_revoked',
  'failed_login',
  'access_denied',
]);

function normalizeEventType(raw: string): AdminLoginEventType {
  return VALID_EVENT_TYPES.has(raw as AdminLoginEventType)
    ? (raw as AdminLoginEventType)
    : 'login';
}

export class AdminService {
  private readonly sqlite: Database.Database;
  private readonly auth: AuthService;
  private readonly applyEngine: ApplyEngineService;
  private readonly screenshotsDir: string;
  private readonly logger?: StructuredLogger;

  constructor(options: {
    sqlite: Database.Database;
    auth: AuthService;
    applyEngine: ApplyEngineService;
    screenshotsDir: string;
    logger?: StructuredLogger;
  }) {
    this.sqlite = options.sqlite;
    this.auth = options.auth;
    this.applyEngine = options.applyEngine;
    this.screenshotsDir = options.screenshotsDir;
    this.logger = options.logger;
  }

  /**
   * Defense-in-depth server-side admin verification used by every admin:* handler.
   * Only the exact authorized Gmail address can pass.
   */
  assertAdminByToken(
    token?: string | null,
    meta?: { ipAddress?: string; userAgent?: string }
  ): AuthUser {
    const user = this.auth.verifySession(token);
    if (!user) {
      throw new AuthError('Please sign in to continue.', 401);
    }
    if (!isAuthorizedAdminEmail(user.email)) {
      this.auth.recordLoginEvent({
        userId: user.id,
        loginId: user.loginId || formatUserLoginId(user.id),
        email: user.email,
        fullName: user.fullName,
        eventType: 'access_denied',
        ipAddress: meta?.ipAddress ?? '',
        userAgent: meta?.userAgent ?? '',
      });
      this.logger?.warn('admin-security', 'Blocked unauthorized admin console access attempt', {
        userId: user.id,
        email: user.email,
      });
      throw new AuthError(
        'Admin console access is strictly restricted to the authorized administrator account.',
        403
      );
    }
    return user;
  }

  getOverview(params: {
    token?: string;
    search?: string;
    ipAddress?: string;
    userAgent?: string;
  }): AdminOverviewSnapshot {
    this.assertAdminByToken(params.token, {
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    const userRows = this.sqlite
      .prepare(
        `SELECT id, login_id, email, full_name, role, COALESCE(is_suspended, 0) AS is_suspended,
                last_login_at, last_active_at, created_at
         FROM users
         ORDER BY created_at DESC`
      )
      .all() as RawUserRow[];

    const sessionCounts = this.sqlite
      .prepare(
        `SELECT user_id, COUNT(*) AS cnt
         FROM auth_sessions
         WHERE expires_at > ?
         GROUP BY user_id`
      )
      .all(nowIso) as RawSessionCountRow[];
    const sessionsByUser = new Map<number, number>(sessionCounts.map((r) => [r.user_id, r.cnt]));

    const loginRows = this.sqlite
      .prepare(
        `SELECT id, user_id, login_id, email, full_name, event_type, ip_address, user_agent, created_at
         FROM user_login_events
         ORDER BY created_at DESC, id DESC
         LIMIT 200`
      )
      .all() as RawLoginEventRow[];

    const appRows = this.sqlite
      .prepare(
        `SELECT a.id, a.job_id, a.user_id, a.status, a.submitted_at, a.updated_at,
                j.company, j.title, j.source, j.apply_url, j.url,
                (SELECT d.ats_score FROM document_versions d WHERE d.job_id = a.job_id ORDER BY d.created_at DESC LIMIT 1) AS ats_score
         FROM applications a
         JOIN jobs j ON j.id = a.job_id
         ORDER BY COALESCE(a.submitted_at, a.updated_at) DESC
         LIMIT 300`
      )
      .all() as RawAppRow[];

    const activeQueueCountRow = this.sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt FROM apply_queue WHERE status IN ('queued', 'running', 'review_pending', 'needs_human')`
      )
      .get() as { cnt?: number } | undefined;

    const userById = new Map<number, RawUserRow>(userRows.map((u) => [u.id, u]));
    const fallbackOwner =
      userRows.find((u) => isAuthorizedAdminEmail(u.email)) ??
      userRows.find((u) => u.role === 'owner') ??
      userRows[0] ??
      null;

    const allLogins: AdminLoginEventRecord[] = loginRows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      loginId: row.login_id,
      email: row.email,
      fullName: row.full_name,
      eventType: normalizeEventType(row.event_type),
      ipAddress: row.ip_address || '',
      userAgent: row.user_agent || '',
      createdAt: row.created_at,
    }));

    const loginsByUser = new Map<number, AdminLoginEventRecord[]>();
    for (const ev of allLogins) {
      if (ev.userId != null) {
        const list = loginsByUser.get(ev.userId) ?? [];
        list.push(ev);
        loginsByUser.set(ev.userId, list);
      }
    }

    const allApps: AdminUserApplicationSummary[] = appRows.map((row) => {
      const owner = (row.user_id != null ? userById.get(row.user_id) : undefined) ?? fallbackOwner;
      return {
        id: row.id,
        jobId: row.job_id,
        userId: owner?.id ?? row.user_id,
        userEmail: owner?.email ?? 'unassigned',
        userName: owner?.full_name ?? 'Workspace User',
        company: row.company,
        roleTitle: row.title,
        source: row.source,
        status: row.status,
        applyUrl: row.apply_url || row.url || '',
        atsScore: row.ats_score != null ? Math.round(row.ats_score) : null,
        submittedAt: row.submitted_at,
        updatedAt: row.updated_at,
      };
    });

    const appsByUser = new Map<number, AdminUserApplicationSummary[]>();
    for (const app of allApps) {
      if (app.userId != null) {
        const list = appsByUser.get(app.userId) ?? [];
        list.push(app);
        appsByUser.set(app.userId, list);
      }
    }

    const allUsers: AdminUserRecord[] = userRows.map((row) => {
      const loginId = row.login_id?.trim() || formatUserLoginId(row.id);
      const isSuspended = Boolean(row.is_suspended);
      const activeSessionsCount = isSuspended ? 0 : (sessionsByUser.get(row.id) ?? 0);
      const activityState = classifyUserActivityState({
        isSuspended,
        activeSessionsCount,
        lastActiveAt: row.last_active_at,
        lastLoginAt: row.last_login_at,
        nowMs,
      });
      const userApps = appsByUser.get(row.id) ?? [];
      const interviewsCount = userApps.filter(
        (a) => a.status === 'interview' || a.status === 'offer'
      ).length;
      const offersCount = userApps.filter((a) => a.status === 'offer').length;
      const companySet = new Set<string>();
      for (const a of userApps) {
        if (a.company) companySet.add(a.company);
        if (companySet.size >= 6) break;
      }

      return {
        id: row.id,
        loginId,
        email: row.email,
        fullName: row.full_name,
        role: row.role === 'owner' ? 'owner' : 'member',
        isAdmin: isAuthorizedAdminEmail(row.email),
        isSuspended,
        activityState,
        activeSessionsCount,
        lastLoginAt: row.last_login_at,
        lastActiveAt: row.last_active_at,
        createdAt: row.created_at,
        totalApplications: userApps.length,
        interviewsCount,
        offersCount,
        activeTargetCompanies: Array.from(companySet),
        recentApplications: userApps.slice(0, 25),
        recentLogins: (loginsByUser.get(row.id) ?? []).slice(0, 25),
      };
    });

    const q = (params.search ?? '').trim().toLowerCase();
    const filteredUsers = q
      ? allUsers.filter(
          (u) =>
            u.fullName.toLowerCase().includes(q) ||
            u.email.toLowerCase().includes(q) ||
            u.loginId.toLowerCase().includes(q) ||
            u.activeTargetCompanies.some((c) => c.toLowerCase().includes(q))
        )
      : allUsers;

    return {
      generatedAt: nowIso,
      authorizedAdminEmail: getAuthorizedAdminEmail(),
      totals: {
        totalUsers: allUsers.length,
        activeUsersNow: allUsers.filter((u) => u.activityState === 'active').length,
        idleUsers: allUsers.filter((u) => u.activityState === 'idle').length,
        offlineUsers: allUsers.filter((u) => u.activityState === 'offline').length,
        suspendedUsers: allUsers.filter((u) => u.activityState === 'suspended').length,
        activeSessions: Array.from(sessionsByUser.values()).reduce((sum, n) => sum + n, 0),
        totalApplications: allApps.length,
        totalInterviews: allApps.filter((a) => a.status === 'interview' || a.status === 'offer')
          .length,
        totalOffers: allApps.filter((a) => a.status === 'offer').length,
        activeApplyQueueCount: Number(activeQueueCountRow?.cnt ?? 0),
      },
      users: filteredUsers,
      recentLogins: allLogins.slice(0, 60),
      recentApplications: allApps.slice(0, 60),
    };
  }

  async getBrowserPreview(params: {
    token?: string;
    limit?: number;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<AdminBrowserPreviewSnapshot> {
    this.assertAdminByToken(params.token, {
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const limit = Math.max(1, Math.min(params.limit ?? 12, 20));
    const autoStatus = this.applyEngine.getAutonomousStatus();
    const agentCtx = browserPreviewRegistry.getAgentContext();
    const browserCheck = await detectChromiumAvailability();

    // Combine live in-memory frames + recent persisted Playwright apply screenshots from SQLite
    const merged: AdminBrowserFrameRecord[] = [...browserPreviewRegistry.listFrames(limit)];
    const seenKeys = new Set(merged.map((f) => `${f.queueItemId}:${f.step}:${f.timestamp}`));

    const queueRows = this.sqlite
      .prepare(
        `SELECT q.id, q.job_id, q.user_id, q.status, q.screenshots_json, q.updated_at,
                j.company, j.title, j.apply_url
         FROM apply_queue q
         LEFT JOIN jobs j ON j.id = q.job_id
         WHERE q.screenshots_json IS NOT NULL AND q.screenshots_json != '[]'
         ORDER BY q.updated_at DESC
         LIMIT 12`
      )
      .all() as RawQueueRow[];

    for (const row of queueRows) {
      if (merged.length >= limit) break;
      let shots: ApplyStepScreenshot[] = [];
      try {
        shots = JSON.parse(row.screenshots_json) as ApplyStepScreenshot[];
      } catch {
        shots = [];
      }
      for (const shot of [...shots].reverse()) {
        if (merged.length >= limit) break;
        const dedupeKey = `${row.id}:${shot.step}:${shot.timestamp}`;
        if (seenKeys.has(dedupeKey)) continue;
        const dataUrl = readConfinedScreenshotDataUrl(shot.imagePath, this.screenshotsDir);
        if (!dataUrl) continue;
        seenKeys.add(dedupeKey);
        merged.push({
          id: `disk-${row.id}-${shot.step}`,
          queueItemId: row.id,
          jobId: row.job_id,
          jobTitle: row.title || 'Application Form',
          company: row.company || 'Employer ATS',
          step: shot.step,
          label: shot.label,
          url: shot.url || row.apply_url || '',
          timestamp: shot.timestamp,
          imageDataUrl: dataUrl,
          source: 'apply_step',
        });
      }
    }

    merged.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    const recentFrames = merged.slice(0, limit);
    const latestFrame = recentFrames[0] ?? null;

    return {
      agentRunning: autoStatus.running,
      agentStep: autoStatus.currentStep,
      currentJobTitle: autoStatus.currentJobTitle ?? agentCtx.currentJobTitle ?? latestFrame?.jobTitle ?? null,
      currentCompany: autoStatus.currentCompany ?? agentCtx.currentCompany ?? latestFrame?.company ?? null,
      currentUrl: agentCtx.currentUrl ?? latestFrame?.url ?? null,
      currentUserEmail: agentCtx.currentUserEmail ?? null,
      lastMessage: autoStatus.lastMessage,
      updatedAt: autoStatus.updatedAt ?? agentCtx.updatedAt ?? new Date().toISOString(),
      browserAvailable: browserCheck.available,
      latestFrame,
      recentFrames,
    };
  }

  async captureBrowserFrame(params: {
    token?: string;
    targetUrl?: string;
    localFallbackUrl?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ ok: boolean; frame: AdminBrowserFrameRecord | null; message: string }> {
    this.assertAdminByToken(params.token, {
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    const autoStatus = this.applyEngine.getAutonomousStatus();
    const agentCtx = browserPreviewRegistry.getAgentContext();

    // Pick explicit admin targetUrl, or active external job URL, or local workspace preview
    let targetUrl = (params.targetUrl ?? '').trim();
    if (!targetUrl && agentCtx.currentUrl && /^https?:\/\//i.test(agentCtx.currentUrl)) {
      if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(agentCtx.currentUrl)) {
        targetUrl = agentCtx.currentUrl;
      }
    }

    return captureAdminLiveBrowserFrame({
      targetUrl: targetUrl || undefined,
      localFallbackUrl: params.localFallbackUrl,
      jobTitle: autoStatus.currentJobTitle ?? agentCtx.currentJobTitle ?? undefined,
      company: autoStatus.currentCompany ?? agentCtx.currentCompany ?? undefined,
    });
  }

  revokeUserSessions(params: {
    token?: string;
    userId: number;
    ipAddress?: string;
    userAgent?: string;
  }): { ok: boolean; revokedCount: number } {
    const admin = this.assertAdminByToken(params.token, {
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    if (params.userId === admin.id) {
      throw new AuthError('Cannot revoke your own active administrator session from here.', 400);
    }

    const target = this.sqlite
      .prepare('SELECT id, login_id, email, full_name FROM users WHERE id = ?')
      .get(params.userId) as
      | { id: number; login_id: string | null; email: string; full_name: string }
      | undefined;
    if (!target) {
      throw new AuthError(`User #${params.userId} not found.`, 404);
    }

    const res = this.sqlite
      .prepare('DELETE FROM auth_sessions WHERE user_id = ?')
      .run(params.userId);

    this.auth.recordLoginEvent({
      userId: target.id,
      loginId: target.login_id || formatUserLoginId(target.id),
      email: target.email,
      fullName: target.full_name,
      eventType: 'session_revoked',
      ipAddress: params.ipAddress ?? '',
      userAgent: `Revoked by admin (${admin.email})`,
    });

    this.logger?.info('admin', 'Revoked user sessions', {
      adminEmail: admin.email,
      targetUserId: target.id,
      revokedCount: res.changes,
    });

    return { ok: true, revokedCount: Number(res.changes ?? 0) };
  }

  toggleUserActive(params: {
    token?: string;
    userId: number;
    suspended: boolean;
    ipAddress?: string;
    userAgent?: string;
  }): { ok: boolean; userId: number; suspended: boolean } {
    const admin = this.assertAdminByToken(params.token, {
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    if (params.userId === admin.id) {
      throw new AuthError('Cannot suspend the authorized administrator account.', 400);
    }

    const target = this.sqlite
      .prepare('SELECT id, login_id, email, full_name FROM users WHERE id = ?')
      .get(params.userId) as
      | { id: number; login_id: string | null; email: string; full_name: string }
      | undefined;
    if (!target) {
      throw new AuthError(`User #${params.userId} not found.`, 404);
    }
    if (isAuthorizedAdminEmail(target.email)) {
      throw new AuthError('Cannot suspend the authorized administrator account.', 400);
    }

    const nowIso = new Date().toISOString();
    this.sqlite
      .prepare('UPDATE users SET is_suspended = ?, updated_at = ? WHERE id = ?')
      .run(params.suspended ? 1 : 0, nowIso, params.userId);

    if (params.suspended) {
      this.sqlite.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(params.userId);
      this.auth.recordLoginEvent({
        userId: target.id,
        loginId: target.login_id || formatUserLoginId(target.id),
        email: target.email,
        fullName: target.full_name,
        eventType: 'session_revoked',
        ipAddress: params.ipAddress ?? '',
        userAgent: `Account suspended by admin (${admin.email})`,
      });
    }

    return { ok: true, userId: params.userId, suspended: params.suspended };
  }
}
