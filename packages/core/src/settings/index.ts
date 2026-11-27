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

const PLACEHOLDER_VALUE_RE = /^(MY_|YOUR_|CHANGE|REPLACE|<|EXAMPLE_|PLACEHOLDER|TODO_|INSERT_)/i;

/**
 * Returns true if a secret or configuration string looks like an unedited template placeholder
 * (e.g. "MY_GEMINI_API_KEY", "YOUR_API_KEY", "MY_APP_URL", "<token>", "CHANGE_ME").
 */
export function isPlaceholderValue(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return PLACEHOLDER_VALUE_RE.test(trimmed);
}

/**
 * Normalizes a secret/config value, returning null when empty or a template placeholder.
 */
export function normalizeConfiguredValue(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || isPlaceholderValue(trimmed)) {
    return null;
  }
  return trimmed;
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

    // Per-key repair: keep every valid persisted key and reset only malformed keys
    const repaired: Record<string, unknown> = { ...DEFAULT_APP_SETTINGS };
    const repairedKeys: string[] = [];
    const shape = AppSettingsSchema.shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>;

    for (const key of Object.keys(shape)) {
      const candidate = raw[key];
      const fieldResult = shape[key].safeParse(candidate);
      if (fieldResult.success) {
        repaired[key] = fieldResult.data;
      } else {
        repairedKeys.push(key);
      }
    }

    this.logger?.warn('settings', 'Repaired invalid persisted settings keys while preserving valid keys', {
      repairedKeys,
    });

    const finalParsed = AppSettingsSchema.safeParse(repaired);
    return finalParsed.success ? finalParsed.data : { ...DEFAULT_APP_SETTINGS };
  }

  updateSettings(patch: unknown): AppSettings {
    const validatedPatch = PartialAppSettingsSchema.parse(patch);
    const existingRows = this.db.select().from(settingsTable).all();
    const existingSerialized = new Map(existingRows.map((row) => [row.key, row.value]));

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

    const changedEntries: Array<[string, string]> = [];
    for (const [key, value] of Object.entries(next)) {
      const serialized = JSON.stringify(value);
      if (existingSerialized.get(key) !== serialized) {
        changedEntries.push([key, serialized]);
      }
    }

    if (changedEntries.length > 0) {
      this.db.transaction((tx) => {
        for (const [key, serialized] of changedEntries) {
          tx.insert(settingsTable)
            .values({
              key,
              value: serialized,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: settingsTable.key,
              set: {
                value: serialized,
                updatedAt: now,
              },
            })
            .run();
        }
      });
    }

    this.logger?.info('settings', 'Updated workspace settings', {
      updatedKeys: changedEntries.map(([k]) => k),
      activeProvider: next.activeProvider,
    });

    return next;
  }

  setSecret(key: SecretKeyName, plaintext: string): void {
    const trimmed = plaintext.trim();
    if (!trimmed) {
      throw new Error(`Secret "${key}" cannot be empty`);
    }
    if (isPlaceholderValue(trimmed)) {
      throw new Error(`Secret "${key}" looks like an unedited placeholder value. Please paste a real credential.`);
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
    const envFallback = normalizeConfiguredValue(envMap[key]);

    const row = this.db
      .select()
      .from(encryptedSecretsTable)
      .where(eq(encryptedSecretsTable.key, key))
      .get();

    if (row) {
      try {
        const decrypted = normalizeConfiguredValue(this.encryptor.decryptString(row.ciphertext));
        if (decrypted) {
          return decrypted;
        }
      } catch (err) {
        this.logger?.error('settings', `Failed to decrypt secret ${key}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return envFallback;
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
