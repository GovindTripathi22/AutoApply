import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { LogEntry, LogLevel } from '@autoapply/shared';

const SECRET_KEYS = ['apiKey', 'apikey', 'api_key', 'token', 'secret', 'password', 'authorization'];

export function redactSensitive(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.some((sk) => k.toLowerCase().includes(sk))) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v);
      }
    }
    return out;
  }
  return value;
}

export class StructuredLogger {
  private readonly logFilePath: string;
  private readonly maxBufferSize: number;
  private readonly maxFileBytes: number;
  private readonly maxBackupFiles: number;
  private buffer: LogEntry[] = [];

  constructor(
    logFilePath: string,
    maxBufferSize = 500,
    options?: { maxFileBytes?: number; maxBackupFiles?: number }
  ) {
    this.logFilePath = logFilePath;
    this.maxBufferSize = maxBufferSize;
    this.maxFileBytes = options?.maxFileBytes ?? 5 * 1024 * 1024;
    this.maxBackupFiles = options?.maxBackupFiles ?? 3;
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
    this.hydrateFromFile();
  }

  private rotateIfNeeded(incomingBytes: number): void {
    if (this.maxFileBytes <= 0) return;
    try {
      if (!fs.existsSync(this.logFilePath)) return;
      const stat = fs.statSync(this.logFilePath);
      if (stat.size + incomingBytes < this.maxFileBytes) return;

      for (let idx = this.maxBackupFiles; idx >= 1; idx -= 1) {
        const src = idx === 1 ? this.logFilePath : `${this.logFilePath}.${idx - 1}`;
        const dst = `${this.logFilePath}.${idx}`;
        if (fs.existsSync(src)) {
          if (idx === this.maxBackupFiles && fs.existsSync(dst)) {
            fs.unlinkSync(dst);
          }
          fs.renameSync(src, dst);
        }
      }
    } catch {
      // Never crash application logging due to rotation filesystem contention
    }
  }

  getFilePath(): string {
    return this.logFilePath;
  }

  private hydrateFromFile(): void {
    if (!fs.existsSync(this.logFilePath)) return;
    try {
      const content = fs.readFileSync(this.logFilePath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      const recent = lines.slice(-this.maxBufferSize);
      const parsed: LogEntry[] = [];
      for (const line of recent) {
        try {
          const item = JSON.parse(line) as LogEntry;
          if (item && item.id && item.timestamp && item.level && item.message) {
            parsed.push(item);
          }
        } catch {
          // Ignore malformed log line
        }
      }
      this.buffer = parsed;
    } catch {
      this.buffer = [];
    }
  }

  log(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): LogEntry {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      scope,
      message,
      meta: meta ? (redactSensitive(meta) as Record<string, unknown>) : undefined,
    };

    this.buffer.push(entry);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer = this.buffer.slice(-this.maxBufferSize);
    }

    try {
      const line = `${JSON.stringify(entry)}\n`;
      this.rotateIfNeeded(Buffer.byteLength(line, 'utf8'));
      fs.appendFileSync(this.logFilePath, line, 'utf8');
    } catch {
      // Keep buffer operational even if disk append fails
    }

    return entry;
  }

  debug(scope: string, message: string, meta?: Record<string, unknown>): LogEntry {
    return this.log('debug', scope, message, meta);
  }

  info(scope: string, message: string, meta?: Record<string, unknown>): LogEntry {
    return this.log('info', scope, message, meta);
  }

  warn(scope: string, message: string, meta?: Record<string, unknown>): LogEntry {
    return this.log('warn', scope, message, meta);
  }

  error(scope: string, message: string, meta?: Record<string, unknown>): LogEntry {
    return this.log('error', scope, message, meta);
  }

  query(options?: { level?: LogLevel | 'all'; search?: string; limit?: number }): LogEntry[] {
    const level = options?.level ?? 'all';
    const search = (options?.search ?? '').trim().toLowerCase();
    const limit = options?.limit ?? 200;

    const filtered = this.buffer.filter((entry) => {
      if (level !== 'all' && entry.level !== level) return false;
      if (!search) return true;
      const hay = `${entry.scope} ${entry.message} ${JSON.stringify(entry.meta ?? {})}`.toLowerCase();
      return hay.includes(search);
    });

    return filtered.slice(-limit).reverse();
  }

  count(): number {
    return this.buffer.length;
  }

  clear(): void {
    this.buffer = [];
    try {
      fs.writeFileSync(this.logFilePath, '', 'utf8');
    } catch {
      // Ignore write error
    }
    this.info('logger', 'Cleared local log file and in-memory log buffer');
  }
}
