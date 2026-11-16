import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import {
  AppSettingsSchema,
  DEFAULT_APP_SETTINGS,
  PartialAppSettingsSchema,
  type AppSettings,
  type SecretStatus,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { encryptedSecretsTable, settingsTable } from '../db/schema';
import type { StructuredLogger } from '../logger';

export interface SecretEncryptor {
  readonly backend: 'electron-safe-storage' | 'aes-256-gcm-local';
  isAvailable(): boolean;
  encryptString(plaintext: string): string;
  decryptString(ciphertext: string): string;
}

export class LocalAesSecretEncryptor implements SecretEncryptor {
  readonly backend = 'aes-256-gcm-local' as const;
  private readonly key: Buffer;

  constructor(keyFilePath?: string) {
    if (keyFilePath && keyFilePath !== ':memory:') {
      fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
      if (fs.existsSync(keyFilePath)) {
        const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
        this.key = Buffer.from(hex, 'hex');
      } else {
        this.key = crypto.randomBytes(32);
        fs.writeFileSync(keyFilePath, this.key.toString('hex'), { mode: 0o600 });
      }
    } else {
      const material = `${os.hostname()}:${os.userInfo().username}:autoapply-local-vault`;
      this.key = crypto.createHash('sha256').update(material).digest();
    }
  }

  isAvailable(): boolean {
    return true;
  }

  encryptString(plaintext: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
  }

  decryptString(ciphertext: string): string {
    const [ivB64, tagB64, dataB64] = ciphertext.split('.');
    if (!ivB64 || !tagB64 || !dataB64) {
      throw new Error('Malformed encrypted secret payload');
    }
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const encrypted = Buffer.from(dataB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}

export type SecretKeyName =
  | 'gemini_api_key'
  | 'groq_api_key'
  | 'adzuna_app_id'
  | 'adzuna_app_key'
  | 'jooble_api_key'
  | 'smtp_password'
  | 'gmail_access_token'
  | 'imap_password';

export class SettingsStore {
  private readonly db: AutoApplyDb;
  private readonly encryptor: SecretEncryptor;
  private readonly logger?: StructuredLogger;

  constructor(options: {
    db: AutoApplyDb;
    encryptor?: SecretEncryptor;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.encryptor = options.encryptor ?? new LocalAesSecretEncryptor();
    this.logger = options.logger;
  }

  getSettings(): AppSettings {
    const rows = this.db.select().from(settingsTable).all();
    const raw: Record<string, unknown> = { ...DEFAULT_APP_SETTINGS };

    for (const row of rows) {
      try {
        raw[row.key] = JSON.parse(row.value);
      } catch {
        raw[row.key] = row.value;
      }
    }

    const parsed = AppSettingsSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }

    this.logger?.warn('settings', 'Invalid persisted settings detected; falling back to defaults');
    return { ...DEFAULT_APP_SETTINGS };
  }

  updateSettings(patch: unknown): AppSettings {
    const validatedPatch = PartialAppSettingsSchema.parse(patch);
    const current = this.getSettings();
    const next = AppSettingsSchema.parse({
      ...current,
      ...validatedPatch,
      applyModeBySource: {
        ...current.applyModeBySource,
        ...(validatedPatch.applyModeBySource ?? {}),
      },
      applyDailyCaps: {
        ...current.applyDailyCaps,
        ...(validatedPatch.applyDailyCaps ?? {}),
      },
    });
    const now = new Date().toISOString();

    for (const [key, value] of Object.entries(next)) {
      this.db
        .insert(settingsTable)
        .values({
          key,
          value: JSON.stringify(value),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: {
            value: JSON.stringify(value),
            updatedAt: now,
          },
        })
        .run();
    }

    this.logger?.info('settings', 'Updated workspace settings', {
      updatedKeys: Object.keys(validatedPatch),
      activeProvider: next.activeProvider,
    });

    return next;
  }

  setSecret(key: SecretKeyName, plaintext: string): void {
    const trimmed = plaintext.trim();
    if (!trimmed) {
      throw new Error(`Secret "${key}" cannot be empty`);
    }
    const ciphertext = this.encryptor.encryptString(trimmed);
    const now = new Date().toISOString();

    this.db
      .insert(encryptedSecretsTable)
      .values({
        key,
        ciphertext,
        backend: this.encryptor.backend,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: encryptedSecretsTable.key,
        set: {
          ciphertext,
          backend: this.encryptor.backend,
          updatedAt: now,
        },
      })
      .run();

    this.logger?.info('settings', `Stored encrypted secret for ${key}`, {
      backend: this.encryptor.backend,
    });
  }

  getSecret(key: SecretKeyName): string | null {
    const envMap: Record<SecretKeyName, string | undefined> = {
      gemini_api_key: process.env.GEMINI_API_KEY,
      groq_api_key: process.env.GROQ_API_KEY,
      adzuna_app_id: process.env.ADZUNA_APP_ID,
      adzuna_app_key: process.env.ADZUNA_APP_KEY,
      jooble_api_key: process.env.JOOBLE_API_KEY,
      smtp_password: process.env.SMTP_PASSWORD,
      gmail_access_token: process.env.GMAIL_ACCESS_TOKEN,
      imap_password: process.env.IMAP_PASSWORD,
    };
    const envFallback = envMap[key];

    const row = this.db
      .select()
      .from(encryptedSecretsTable)
      .where(eq(encryptedSecretsTable.key, key))
      .get();

    if (row) {
      try {
        return this.encryptor.decryptString(row.ciphertext);
      } catch (err) {
        this.logger?.error('settings', `Failed to decrypt secret ${key}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return envFallback?.trim() ? envFallback.trim() : null;
  }

  deleteSecret(key: SecretKeyName): void {
    this.db.delete(encryptedSecretsTable).where(eq(encryptedSecretsTable.key, key)).run();
    this.logger?.info('settings', `Removed stored secret ${key}`);
  }

  getSecretStatus(): SecretStatus {
    return {
      geminiKeyConfigured: Boolean(this.getSecret('gemini_api_key')),
      groqKeyConfigured: Boolean(this.getSecret('groq_api_key')),
      adzunaConfigured: Boolean(this.getSecret('adzuna_app_id') && this.getSecret('adzuna_app_key')),
      joobleConfigured: Boolean(this.getSecret('jooble_api_key')),
      smtpPasswordConfigured: Boolean(this.getSecret('smtp_password')),
      gmailTokenConfigured: Boolean(this.getSecret('gmail_access_token')),
      imapPasswordConfigured: Boolean(this.getSecret('imap_password')),
      encryptionBackend: this.encryptor.backend,
    };
  }
}
