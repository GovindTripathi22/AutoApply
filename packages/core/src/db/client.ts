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

  // Performance indexes for hot lookup, queue claim, and auth session paths
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_jobs_status_score ON jobs (status, match_score);
    CREATE INDEX IF NOT EXISTS idx_jobs_source_posted ON jobs (source, posted_at);
    CREATE INDEX IF NOT EXISTS idx_apply_queue_status_job ON apply_queue (status, job_id);
    CREATE INDEX IF NOT EXISTS idx_applications_job_status ON applications (job_id, status);
    CREATE INDEX IF NOT EXISTS idx_document_versions_job ON document_versions (job_id, version_number);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expires ON auth_sessions (user_id, expires_at);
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

