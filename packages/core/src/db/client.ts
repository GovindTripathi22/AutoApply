import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';

export type AutoApplyDb = BetterSQLite3Database<typeof schema>;

export interface DatabaseContext {
  sqlite: Database.Database;
  db: AutoApplyDb;
  dbPath: string;
  migrationsFolder: string;
  close: () => void;
}

export function resolveMigrationsFolder(customFolder?: string): string {
  if (customFolder && fs.existsSync(customFolder)) {
    return customFolder;
  }
  const moduleDir =
    typeof __dirname !== 'undefined'
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, 'migrations'),
    path.resolve(process.cwd(), 'packages/core/src/db/migrations'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not locate Drizzle SQLite migrations folder.');
}

export function createDatabase(
  dbPath: string,
  options?: { migrationsFolder?: string }
): DatabaseContext {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  const db = drizzle(sqlite, { schema });
  const migrationsFolder = resolveMigrationsFolder(options?.migrationsFolder);
  migrate(db, { migrationsFolder });

  const ensureColumn = (table: string, column: string, definition: string) => {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  // Phase 12: User login IDs, live activity timestamps, suspension state, and application attribution
  ensureColumn('users', 'login_id', 'TEXT');
  ensureColumn('users', 'last_active_at', 'TEXT');
  ensureColumn('users', 'is_suspended', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('auth_sessions', 'last_seen_at', 'TEXT');
  ensureColumn('auth_sessions', 'ip_address', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('auth_sessions', 'user_agent', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('applications', 'user_id', 'INTEGER');
  ensureColumn('apply_queue', 'user_id', 'INTEGER');

  // Backfill deterministic login IDs for any pre-existing user rows
  const missingLoginIds = sqlite
    .prepare("SELECT id FROM users WHERE login_id IS NULL OR TRIM(login_id) = ''")
    .all() as Array<{ id: number }>;
  const updateLoginIdStmt = sqlite.prepare('UPDATE users SET login_id = ? WHERE id = ?');
  for (const row of missingLoginIds) {
    updateLoginIdStmt.run(`USR-${String(row.id).padStart(4, '0')}`, row.id);
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS user_login_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      login_id TEXT NOT NULL,
      email TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL,
      ip_address TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  // Performance indexes for hot lookup, queue claim, auth session, and admin audit paths
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_jobs_status_score ON jobs (status, match_score);
    CREATE INDEX IF NOT EXISTS idx_jobs_source_posted ON jobs (source, posted_at);
    CREATE INDEX IF NOT EXISTS idx_apply_queue_status_job ON apply_queue (status, job_id);
    CREATE INDEX IF NOT EXISTS idx_applications_job_status ON applications (job_id, status);
    CREATE INDEX IF NOT EXISTS idx_applications_user_id ON applications (user_id);
    CREATE INDEX IF NOT EXISTS idx_document_versions_job ON document_versions (job_id, version_number);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expires ON auth_sessions (user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_user_login_events_user_created ON user_login_events (user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_login_events_created ON user_login_events (created_at);
    CREATE INDEX IF NOT EXISTS idx_founder_outreach_job ON founder_outreach (job_id);
    CREATE INDEX IF NOT EXISTS idx_app_notifications_read ON app_notifications (read, created_at);
  `);

  return {
    sqlite,
    db,
    dbPath,
    migrationsFolder,
    close: () => sqlite.close(),
  };
}

