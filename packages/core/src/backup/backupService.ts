import fs from 'fs';
import os from 'os';
import path from 'path';
import type { BackupExportResult } from '@autoapply/shared';
import type { DatabaseContext } from '../db/client';
import {
  applicationsTable,
  documentVersionsTable,
  jobsTable,
  projectsTable,
} from '../db/schema';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import { buildZipBuffer, type ZipInputEntry } from './zipWriter';

function collectFilesRecursively(dirPath: string, rootPrefix: string): ZipInputEntry[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries: ZipInputEntry[] = [];

  const walk = (currentDir: string) => {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const dirent of dirents) {
      const fullPath = path.join(currentDir, dirent.name);
      if (dirent.isDirectory()) {
        walk(fullPath);
      } else if (dirent.isFile()) {
        const rel = path.relative(dirPath, fullPath).replace(/\\/g, '/');
        const stat = fs.statSync(fullPath);
        entries.push({
          name: `${rootPrefix}/${rel}`,
          data: fs.readFileSync(fullPath),
          mtime: stat.mtime,
        });
      }
    }
  };

  walk(dirPath);
  return entries;
}

export class BackupService {
  private readonly dbCtx: DatabaseContext;
  private readonly settingsStore: SettingsStore;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly documentsRootDir: string;
  private readonly backupsDir: string;
  private readonly logger?: StructuredLogger;

  constructor(options: {
    dbCtx: DatabaseContext;
    settingsStore: SettingsStore;
    rateLimiter: AuditAndRateLimiter;
    documentsRootDir: string;
    backupsDir?: string;
    logger?: StructuredLogger;
  }) {
    this.dbCtx = options.dbCtx;
    this.settingsStore = options.settingsStore;
    this.rateLimiter = options.rateLimiter;
    this.documentsRootDir = options.documentsRootDir;
    this.backupsDir =
      options.backupsDir ??
      (options.dbCtx.dbPath === ':memory:'
        ? path.join(path.dirname(options.documentsRootDir), 'backups')
        : path.join(path.dirname(options.dbCtx.dbPath), 'backups'));
    this.logger = options.logger;
  }

  async exportBackupZip(): Promise<BackupExportResult> {
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const fileName = `autoapply-backup-${stamp}.zip`;
    const entries: ZipInputEntry[] = [];

    // 1. Live WAL-safe SQLite database snapshot
    let dbBuffer: Buffer;
    if (this.dbCtx.dbPath !== ':memory:' && fs.existsSync(this.dbCtx.dbPath)) {
      const tempSnapshot = path.join(os.tmpdir(), `autoapply-snap-${Date.now()}.db`);
      try {
        await this.dbCtx.sqlite.backup(tempSnapshot);
        dbBuffer = fs.readFileSync(tempSnapshot);
      } finally {
        if (fs.existsSync(tempSnapshot)) {
          fs.unlinkSync(tempSnapshot);
        }
      }
    } else {
      dbBuffer = this.dbCtx.sqlite.serialize();
    }
    entries.push({
      name: 'autoapply.db',
      data: dbBuffer,
      mtime: now,
    });

    // 2. Generated documents directory (tailored resumes, cover letters, PDFs)
    const docEntries = collectFilesRecursively(this.documentsRootDir, 'documents');
    entries.push(...docEntries);

    // 3. Manifest (settings summary + counts, zero plaintext secrets)
    const settings = this.settingsStore.getSettings();
    const manifest = {
      exportedAt: now.toISOString(),
      schemaVersion: '0007_outreach_and_platforms',
      counts: {
        jobs: this.dbCtx.db.select().from(jobsTable).all().length,
        applications: this.dbCtx.db.select().from(applicationsTable).all().length,
        projects: this.dbCtx.db.select().from(projectsTable).all().length,
        documentVersions: this.dbCtx.db.select().from(documentVersionsTable).all().length,
        documentFilesIncluded: docEntries.length,
      },
      settings,
      note: 'Encrypted credentials remain stored inside autoapply.db encrypted_secrets table.',
    };
    entries.push({
      name: 'backup-manifest.json',
      data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
      mtime: now,
    });

    const zipBuffer = buildZipBuffer(entries);
    let savedPath: string | null = null;
    try {
      fs.mkdirSync(this.backupsDir, { recursive: true });
      savedPath = path.join(this.backupsDir, fileName);
      fs.writeFileSync(savedPath, zipBuffer);
    } catch {
      savedPath = null;
    }

    const includedFiles = entries.map((e) => e.name);
    this.rateLimiter.recordAudit({
      actionType: 'backup_export',
      target: fileName,
      status: 'succeeded',
      details: {
        sizeBytes: zipBuffer.length,
        filesCount: includedFiles.length,
        savedPath,
      },
    });
    this.logger?.info('backup', `Exported backup archive ${fileName}`, {
      sizeBytes: zipBuffer.length,
      filesCount: includedFiles.length,
    });

    return {
      fileName,
      mimeType: 'application/zip',
      sizeBytes: zipBuffer.length,
      includedFiles,
      base64: zipBuffer.toString('base64'),
      savedPath,
    };
  }
}
