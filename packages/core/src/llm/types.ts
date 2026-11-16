import type { z } from 'zod';
import type {
  LlmEmbedResult,
  LlmGenerateResult,
  LlmProviderId,
  LlmTestConnectionResult,
} from '@autoapply/shared';

export interface LlmGenerateOptions {
  systemInstruction?: string;
  maxRetries?: number;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  readonly displayName: string;

  generate<T = unknown>(
    prompt: string,
    schema?: z.ZodType<T>,
    options?: LlmGenerateOptions
  ): Promise<LlmGenerateResult & { parsed?: T }>;

  embed(text: string): Promise<LlmEmbedResult>;

  testConnection(): Promise<LlmTestConnectionResult>;
}
