import { safeStorage } from 'electron';
import { LocalAesSecretEncryptor, type SecretEncryptor } from '@autoapply/core';

export class ElectronSafeStorageEncryptor implements SecretEncryptor {
  readonly backend = 'electron-safe-storage' as const;
  private readonly fallback: LocalAesSecretEncryptor;

  constructor(fallbackKeyPath: string) {
    this.fallback = new LocalAesSecretEncryptor(fallbackKeyPath);
  }

  isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  encryptString(plaintext: string): string {
    if (this.isAvailable()) {
      const encrypted = safeStorage.encryptString(plaintext);
      return `safe:${encrypted.toString('base64')}`;
    }
    return `aes:${this.fallback.encryptString(plaintext)}`;
  }

  decryptString(ciphertext: string): string {
    if (ciphertext.startsWith('safe:')) {
      const buf = Buffer.from(ciphertext.slice(5), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (ciphertext.startsWith('aes:')) {
      return this.fallback.decryptString(ciphertext.slice(4));
    }
    return this.fallback.decryptString(ciphertext);
  }
}
