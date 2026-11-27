import crypto from 'crypto';
import { desc, eq, lt } from 'drizzle-orm';
import type {
  AppNotificationRecord,
  AuthSessionResult,
  AuthStatus,
  AuthUser,
  NavSection,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import {
  appNotificationsTable,
  applicationsTable,
  applyQueueTable,
  authSessionsTable,
  documentVersionsTable,
  jobsTable,
  savedJobsTable,
  usersTable,
} from '../db/schema';
import type { StructuredLogger } from '../logger';
import { NotFoundError } from '../security/httpSecurity';
import type { ProfileVaultService } from '../vault/profileService';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_AUTH_ATTEMPTS = 10;

export class AuthError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = statusCode;
  }
}

function hashSecret(secret: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return { hash: derived, salt };
}

const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = hashSecret('autoapply-timing-dummy-secret', DUMMY_SALT).hash;

function verifySecret(secret: string, expectedHashHex: string, saltHex: string): boolean {
  try {
    const derived = crypto.scryptSync(secret, saltHex, 64);
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateRecoveryKey(): string {
  const raw = crypto.randomBytes(10).toString('hex').toUpperCase();
  return `AA-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}`;
}

function sanitizeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export class AuthService {
  private readonly db: AutoApplyDb;
  private readonly profileVault: ProfileVaultService;
  private readonly logger?: StructuredLogger;
  private readonly failedAttempts = new Map<string, number[]>();

  constructor(options: {
    db: AutoApplyDb;
    profileVault: ProfileVaultService;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.profileVault = options.profileVault;
    this.logger = options.logger;
  }

  private assertNotRateLimited(key: string): void {
    const now = Date.now();
    const history = (this.failedAttempts.get(key) ?? []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (history.length >= MAX_AUTH_ATTEMPTS) {
      throw new AuthError(
        'Too many failed attempts. Please wait 15 minutes before trying again.',
        429
      );
    }
    this.failedAttempts.set(key, history);
  }

  private recordFailure(key: string): void {
    const now = Date.now();
    const history = (this.failedAttempts.get(key) ?? []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    history.push(now);
    this.failedAttempts.set(key, history);
  }

  private clearFailures(key: string): void {
    this.failedAttempts.delete(key);
  }

  private toPublicUser(row: typeof usersTable.$inferSelect): AuthUser {
    return {
      id: row.id,
      email: row.email,
      fullName: row.fullName,
      role: row.role === 'owner' ? 'owner' : 'member',
      lastLoginAt: row.lastLoginAt ?? null,
      createdAt: row.createdAt,
    };
  }

  private createSession(userId: number): { token: string; expiresAt: string } {
    const nowIso = new Date().toISOString();
    // Clean expired sessions opportunistically
    this.db.delete(authSessionsTable).where(lt(authSessionsTable.expiresAt, nowIso)).run();

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    this.db
      .insert(authSessionsTable)
      .values({
        userId,
        tokenHash,
        expiresAt,
        createdAt: nowIso,
      })
      .run();

    return { token, expiresAt };
  }

  private getConfiguredSetupCode(): string | null {
    const raw = (process.env.OWNER_SETUP_CODE ?? '').trim();
    return raw.length > 0 ? raw : null;
  }

  getStatus(): AuthStatus {
    const existing = this.db.select({ id: usersTable.id }).from(usersTable).limit(1).all();
    const hasUsers = existing.length > 0;
    if (hasUsers) {
      return { hasUsers: true, setupCodeRequired: false };
    }
    const profile = this.profileVault.getProfile();
    return {
      hasUsers: false,
      suggestedEmail: profile.email || undefined,
      suggestedName: profile.fullName || undefined,
      setupCodeRequired: Boolean(this.getConfiguredSetupCode()),
    };
  }

  register(params: {
    fullName: string;
    email: string;
    password: string;
    setupCode?: string;
  }): AuthSessionResult {
    const email = params.email.trim().toLowerCase();
    const fullName = params.fullName.trim();
    if (params.password.length < 8) {
      throw new AuthError('Password must be at least 8 characters long.', 400);
    }

    const allUsers = this.db.select({ id: usersTable.id }).from(usersTable).limit(1).all();
    if (allUsers.length > 0) {
      throw new AuthError(
        'Registration is closed for this private workspace. Please sign in with the owner account.',
        403
      );
    }

    const expectedSetupCode = this.getConfiguredSetupCode();
    if (expectedSetupCode) {
      const provided = (params.setupCode ?? '').trim();
      const expectedDigest = crypto.createHash('sha256').update(expectedSetupCode).digest();
      const providedDigest = crypto.createHash('sha256').update(provided).digest();
      if (!provided || !crypto.timingSafeEqual(expectedDigest, providedDigest)) {
        throw new AuthError(
          'A valid owner setup code is required to initialize this workspace.',
          403
        );
      }
    }

    const existing = this.db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .get();
    if (existing) {
      throw new AuthError('An account with this email already exists. Please sign in.', 409);
    }

    const role = 'owner' as const;

    const pw = hashSecret(params.password);
    const recoveryKey = generateRecoveryKey();
    const rec = hashSecret(recoveryKey);
    const nowIso = new Date().toISOString();

    const inserted = this.db
      .insert(usersTable)
      .values({
        email,
        fullName,
        passwordHash: pw.hash,
        passwordSalt: pw.salt,
        recoveryHash: rec.hash,
        recoverySalt: rec.salt,
        role,
        lastLoginAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    // Sync profile name/email gently if profile is currently blank
    const profile = this.profileVault.getProfile();
    if (!profile.fullName.trim() || !profile.email.trim()) {
      this.profileVault.saveProfile({
        ...profile,
        fullName: profile.fullName.trim() || fullName,
        email: profile.email.trim() || email,
      });
    }

    const session = this.createSession(inserted.id);
    this.logger?.info('auth', 'Local account registered', { userId: inserted.id, role });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      recoveryKey,
      user: this.toPublicUser(inserted),
    };
  }

  login(params: { email: string; password: string }): AuthSessionResult {
    const email = params.email.trim().toLowerCase();
    const rateKey = `login:${email}`;
    this.assertNotRateLimited(rateKey);

    const user = this.db.select().from(usersTable).where(eq(usersTable.email, email)).get();
    const validPassword = user
      ? verifySecret(params.password, user.passwordHash, user.passwordSalt)
      : (verifySecret(params.password, DUMMY_HASH, DUMMY_SALT), false);
    if (!user || !validPassword) {
      this.recordFailure(rateKey);
      throw new AuthError('Invalid email or password.', 401);
    }

    this.clearFailures(rateKey);
    const nowIso = new Date().toISOString();
    const updated = this.db
      .update(usersTable)
      .set({ lastLoginAt: nowIso, updatedAt: nowIso })
      .where(eq(usersTable.id, user.id))
      .returning()
      .get();

    const session = this.createSession(user.id);
    this.logger?.info('auth', 'User signed in', { userId: user.id });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      user: this.toPublicUser(updated ?? user),
    };
  }

  resetPassword(params: {
    email: string;
    recoveryKey: string;
    newPassword: string;
  }): AuthSessionResult {
    const email = params.email.trim().toLowerCase();
    const rateKey = `reset:${email}`;
    this.assertNotRateLimited(rateKey);

    if (params.newPassword.length < 8) {
      throw new AuthError('New password must be at least 8 characters long.', 400);
    }

    const user = this.db.select().from(usersTable).where(eq(usersTable.email, email)).get();
    const normalizedKey = params.recoveryKey.trim().toUpperCase();
    const validKey = user
      ? verifySecret(normalizedKey, user.recoveryHash, user.recoverySalt)
      : (verifySecret(normalizedKey, DUMMY_HASH, DUMMY_SALT), false);
    if (!user || !validKey) {
      this.recordFailure(rateKey);
      throw new AuthError('Invalid email or recovery key.', 401);
    }

    this.clearFailures(rateKey);
    const pw = hashSecret(params.newPassword);
    const nextRecoveryKey = generateRecoveryKey();
    const rec = hashSecret(nextRecoveryKey);
    const nowIso = new Date().toISOString();

    const updated = this.db
      .update(usersTable)
      .set({
        passwordHash: pw.hash,
        passwordSalt: pw.salt,
        recoveryHash: rec.hash,
        recoverySalt: rec.salt,
        lastLoginAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(usersTable.id, user.id))
      .returning()
      .get();

    // Revoke all previous sessions on password reset
    this.db.delete(authSessionsTable).where(eq(authSessionsTable.userId, user.id)).run();
    const session = this.createSession(user.id);

    this.logger?.info('auth', 'Password reset via recovery key', { userId: user.id });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      recoveryKey: nextRecoveryKey,
      user: this.toPublicUser(updated ?? user),
    };
  }

  verifySession(rawToken?: string | null): AuthUser | null {
    if (!rawToken || rawToken.trim().length < 16) return null;
    const tokenHash = hashSessionToken(rawToken.trim());
    const session = this.db
      .select()
      .from(authSessionsTable)
      .where(eq(authSessionsTable.tokenHash, tokenHash))
      .get();

    if (!session) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) {
      this.db.delete(authSessionsTable).where(eq(authSessionsTable.id, session.id)).run();
      return null;
    }

    const user = this.db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, session.userId))
      .get();

    return user ? this.toPublicUser(user) : null;
  }

  logout(rawToken?: string | null): { ok: boolean } {
    if (rawToken && rawToken.trim().length >= 16) {
      const tokenHash = hashSessionToken(rawToken.trim());
      this.db.delete(authSessionsTable).where(eq(authSessionsTable.tokenHash, tokenHash)).run();
    }
    return { ok: true };
  }

  updateAccount(params: { token?: string; fullName: string }): { user: AuthUser } {
    const active = this.verifySession(params.token);
    if (!active) {
      throw new AuthError('Please sign in to update your account.', 401);
    }
    const nowIso = new Date().toISOString();
    const updated = this.db
      .update(usersTable)
      .set({ fullName: params.fullName.trim(), updatedAt: nowIso })
      .where(eq(usersTable.id, active.id))
      .returning()
      .get();

    if (!updated) {
      throw new AuthError('Account not found.', 404);
    }
    return { user: this.toPublicUser(updated) };
  }

  changePassword(params: {
    token?: string;
    currentPassword: string;
    newPassword: string;
  }): { ok: boolean; recoveryKey: string } {
    const active = this.verifySession(params.token);
    if (!active) {
      throw new AuthError('Please sign in to change your password.', 401);
    }
    if (params.newPassword.length < 8) {
      throw new AuthError('New password must be at least 8 characters long.', 400);
    }

    const user = this.db.select().from(usersTable).where(eq(usersTable.id, active.id)).get();
    if (!user || !verifySecret(params.currentPassword, user.passwordHash, user.passwordSalt)) {
      throw new AuthError('Current password is incorrect.', 401);
    }

    const pw = hashSecret(params.newPassword);
    const nextRecoveryKey = generateRecoveryKey();
    const rec = hashSecret(nextRecoveryKey);
    const nowIso = new Date().toISOString();

    this.db
      .update(usersTable)
      .set({
        passwordHash: pw.hash,
        passwordSalt: pw.salt,
        recoveryHash: rec.hash,
        recoverySalt: rec.salt,
        updatedAt: nowIso,
      })
      .where(eq(usersTable.id, user.id))
      .run();

    // Revoke all other sessions for this account while preserving the active caller session
    const currentHash = params.token ? hashSessionToken(params.token.trim()) : null;
    const allUserSessions = this.db
      .select({ id: authSessionsTable.id, tokenHash: authSessionsTable.tokenHash })
      .from(authSessionsTable)
      .where(eq(authSessionsTable.userId, user.id))
      .all();
    for (const s of allUserSessions) {
      if (!currentHash || s.tokenHash !== currentHash) {
        this.db.delete(authSessionsTable).where(eq(authSessionsTable.id, s.id)).run();
      }
    }

    this.logger?.info('auth', 'User changed password', { userId: user.id });
    return { ok: true, recoveryKey: nextRecoveryKey };
  }

  // --- Essential Utilities: Saved Jobs, Notifications & CSV Export ---

  listSavedJobIds(): number[] {
    const rows = this.db
      .select({ jobId: savedJobsTable.jobId })
      .from(savedJobsTable)
      .orderBy(desc(savedJobsTable.createdAt))
      .all();
    return rows.map((r) => r.jobId);
  }

  toggleSavedJob(jobId: number, note = ''): { jobId: number; saved: boolean; savedJobIds: number[] } {
    const existing = this.db
      .select()
      .from(savedJobsTable)
      .where(eq(savedJobsTable.jobId, jobId))
      .get();

    let saved = false;
    if (existing) {
      this.db.delete(savedJobsTable).where(eq(savedJobsTable.jobId, jobId)).run();
      saved = false;
    } else {
      const job = this.db.select({ id: jobsTable.id }).from(jobsTable).where(eq(jobsTable.id, jobId)).get();
      if (!job) {
        throw new NotFoundError(`Job #${jobId} not found`);
      }
      this.db
        .insert(savedJobsTable)
        .values({
          jobId,
          note: note.trim(),
          createdAt: new Date().toISOString(),
        })
        .run();
      saved = true;
    }

    return {
      jobId,
      saved,
      savedJobIds: this.listSavedJobIds(),
    };
  }

  addNotification(params: {
    kind: AppNotificationRecord['kind'];
    title: string;
    message: string;
    targetSection?: NavSection;
  }): void {
    this.db
      .insert(appNotificationsTable)
      .values({
        kind: params.kind,
        title: params.title,
        message: params.message,
        targetSection: params.targetSection ?? 'dashboard',
        read: 0,
        createdAt: new Date().toISOString(),
      })
      .run();
  }

  listNotifications(): { notifications: AppNotificationRecord[]; unreadCount: number } {
    const stored = this.db
      .select()
      .from(appNotificationsTable)
      .orderBy(desc(appNotificationsTable.createdAt))
      .limit(25)
      .all()
      .map(
        (r): AppNotificationRecord => ({
          id: r.id,
          kind: (['info', 'success', 'warning', 'interview'].includes(r.kind)
            ? r.kind
            : 'info') as AppNotificationRecord['kind'],
          title: r.title,
          message: r.message,
          targetSection: r.targetSection as NavSection,
          read: r.read === 1,
          createdAt: r.createdAt,
        })
      );

    // Surface live pending review alert cleanly at the top if there are items awaiting review
    const pendingReview = this.db
      .select({ id: applyQueueTable.id, status: applyQueueTable.status })
      .from(applyQueueTable)
      .all()
      .filter((i) => i.status === 'needs_human' || i.status === 'review_pending');

    const notifications = [...stored];
    if (pendingReview.length > 0 && !stored.some((n) => n.id === -1)) {
      notifications.unshift({
        id: -1,
        kind: 'warning',
        title: `${pendingReview.length} application${pendingReview.length === 1 ? '' : 's'} need quick review`,
        message: 'Open the external link with your 90+ ATS resume and mark as applied.',
        targetSection: 'jobs',
        read: false,
        createdAt: new Date().toISOString(),
      });
    }

    const unreadCount = notifications.filter((n) => !n.read).length;
    return { notifications: notifications.slice(0, 25), unreadCount };
  }

  markNotificationsRead(params: { id?: number; all?: boolean }): { unreadCount: number } {
    if (params.all) {
      this.db.update(appNotificationsTable).set({ read: 1 }).run();
    } else if (typeof params.id === 'number' && params.id > 0) {
      this.db
        .update(appNotificationsTable)
        .set({ read: 1 })
        .where(eq(appNotificationsTable.id, params.id))
        .run();
    }
    const remaining = this.db
      .select({ id: appNotificationsTable.id })
      .from(appNotificationsTable)
      .where(eq(appNotificationsTable.read, 0))
      .all().length;
    return { unreadCount: remaining };
  }

  exportApplicationsCsv(): { fileName: string; csv: string; rowCount: number } {
    const apps = this.db
      .select()
      .from(applicationsTable)
      .orderBy(desc(applicationsTable.updatedAt))
      .all();
    const jobs = this.db.select().from(jobsTable).all();
    const docs = this.db
      .select()
      .from(documentVersionsTable)
      .orderBy(desc(documentVersionsTable.createdAt))
      .all();

    const jobMap = new Map(jobs.map((j) => [j.id, j]));
    const docScoreByJob = new Map<number, number>();
    for (const d of docs) {
      if (!docScoreByJob.has(d.jobId)) {
        docScoreByJob.set(d.jobId, Math.round(d.atsScore));
      }
    }

    const header = [
      'Application ID',
      'Company',
      'Role',
      'Status',
      'Location',
      'Source',
      'Match Score (%)',
      'ATS Score (/100)',
      'Applied At',
      'Updated At',
      'Job Link',
    ];

    const lines = [header.map(sanitizeCsvCell).join(',')];

    for (const app of apps) {
      const job = jobMap.get(app.jobId);
      const row = [
        app.id,
        job?.company ?? '',
        job?.title ?? '',
        app.status,
        job?.location ?? '',
        job?.source ?? '',
        job?.matchScore != null ? Math.round(job.matchScore) : '',
        docScoreByJob.get(app.jobId) ?? '',
        app.submittedAt ?? '',
        app.updatedAt,
        job?.applyUrl || job?.canonicalUrl || job?.url || '',
      ];
      lines.push(row.map(sanitizeCsvCell).join(','));
    }

    const dateStamp = new Date().toISOString().slice(0, 10);
    return {
      fileName: `autoapply-applications-${dateStamp}.csv`,
      csv: lines.join('\n'),
      rowCount: apps.length,
    };
  }
}
