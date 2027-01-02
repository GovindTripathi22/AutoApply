import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type {
  LlmEmbedResult,
  LlmGenerateResult,
  LlmTestConnectionResult,
} from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import { isTransientError, parseAndValidateJson, withRetry } from './retry';
import type { LlmGenerateOptions, LlmProvider } from './types';

const GEMINI_REQUEST_TIMEOUT_MS = 15_000;

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}

export interface GeminiProviderConfig {
  apiKey: string | null;
  chatModel: string;
  embedModel: string;
  logger?: StructuredLogger;
}

export class GeminiLlmProvider implements LlmProvider {
  readonly id = 'gemini' as const;
  readonly displayName = 'Google Gemini (Free Tier)';
  private readonly apiKey: string | null;
  private readonly chatModel: string;
  private readonly embedModel: string;
  private readonly logger?: StructuredLogger;

  constructor(config: GeminiProviderConfig) {
    this.apiKey = config.apiKey;
    this.chatModel = config.chatModel || 'gemini-4-hydrogen';
    this.embedModel = config.embedModel || 'gemini-embedding-2';
    this.logger = config.logger;
  }

  private getClient(): GoogleGenAI {
    if (!this.apiKey) {
      throw new Error(
        'Gemini API key is not configured. Set GEMINI_API_KEY in environment/Secrets or Electron safeStorage.'
      );
    }
    return new GoogleGenAI({
      apiKey: this.apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  async generate<T = unknown>(
    prompt: string,
    schema?: z.ZodType<T>,
    options?: LlmGenerateOptions
  ): Promise<LlmGenerateResult & { parsed?: T }> {
    const started = Date.now();
    const ai = this.getClient();

    const { result, attempts } = await withRetry(
      async () => {
        const response = await ai.models.generateContent({
          model: this.chatModel,
          contents: prompt,
          config: {
            abortSignal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS),
            ...(options?.systemInstruction
              ? { systemInstruction: options.systemInstruction }
              : {}),
            ...(schema ? { responseMimeType: 'application/json' } : {}),
          },
        });

        const text = (response.text ?? '').trim();
        if (!text) {
          throw new Error('Gemini returned an empty response');
        }
        const parsed = schema ? parseAndValidateJson(text, schema) : undefined;
        return { text, parsed };
      },
      {
        maxAttempts: options?.maxRetries ?? 3,
        shouldRetry: (err) => isTransientError(err) && !isTimeoutOrAbortError(err),
        onRetry: (attempt, err, delayMs) => {
          this.logger?.warn('llm:gemini', `Retrying Gemini generate (attempt ${attempt})`, {
            delayMs,
            error: err instanceof Error ? err.message : String(err),
          });
        },
      }
    );

    return {
      provider: this.id,
      model: this.chatModel,
      text: result.text,
      parsed: result.parsed,
      attempts,
      latencyMs: Date.now() - started,
    };
  }

  async embed(text: string): Promise<LlmEmbedResult> {
    const started = Date.now();
    const ai = this.getClient();

    const { result, attempts } = await withRetry(
      async () => {
        const response = await ai.models.embedContent({
          model: this.embedModel,
          contents: text,
          config: {
            abortSignal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS),
          },
        });

        const values = response.embeddings?.[0]?.values;
        if (!Array.isArray(values) || values.length === 0) {
          throw new Error('Gemini embedContent returned an empty embedding vector');
        }
        return values;
      },
      {
        shouldRetry: (err) => isTransientError(err) && !isTimeoutOrAbortError(err),
      }
    );

    return {
      provider: this.id,
      model: this.embedModel,
      dimensions: result.length,
      vector: result,
      attempts,
      latencyMs: Date.now() - started,
    };
  }

  async testConnection(): Promise<LlmTestConnectionResult> {
    const started = Date.now();
    if (!this.apiKey) {
      return {
        provider: this.id,
        ok: false,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message:
          'No GEMINI_API_KEY configured in environment or Electron safeStorage. Add it to Secrets or local keychain to test Gemini.',
      };
    }

    try {
      const pingSchema = z.object({
        status: z.string(),
        provider: z.string(),
      });
      const res = await this.generate(
        'Return a JSON object with {"status":"ok","provider":"gemini"}.',
        pingSchema,
        { maxRetries: 2 }
      );

      return {
        provider: this.id,
        ok: true,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message: `Connected to Gemini (${this.chatModel}) with schema-validated JSON output.`,
        sampleOutput: res.text,
      };
    } catch (error) {
      return {
        provider: this.id,
        ok: false,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
