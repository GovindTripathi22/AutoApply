import type { z } from 'zod';
import type {
  LlmEmbedResult,
  LlmGenerateResult,
  LlmTestConnectionResult,
} from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import { parseAndValidateJson, withRetry } from './retry';
import type { LlmGenerateOptions, LlmProvider } from './types';

export interface OllamaProviderConfig {
  baseUrl: string;
  chatModel: string;
  embedModel: string;
  fetchFn?: typeof fetch;
  logger?: StructuredLogger;
}

export class OllamaLlmProvider implements LlmProvider {
  readonly id = 'ollama' as const;
  readonly displayName = 'Ollama (Local)';
  private readonly baseUrl: string;
  private readonly chatModel: string;
  private readonly embedModel: string;
  private readonly fetchFn: typeof fetch;
  private readonly logger?: StructuredLogger;

  constructor(config: OllamaProviderConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.chatModel = config.chatModel;
    this.embedModel = config.embedModel;
    this.fetchFn = config.fetchFn ?? fetch;
    this.logger = config.logger;
  }

  async generate<T = unknown>(
    prompt: string,
    schema?: z.ZodType<T>,
    options?: LlmGenerateOptions
  ): Promise<LlmGenerateResult & { parsed?: T }> {
    const started = Date.now();
    const effectivePrompt = schema
      ? `${prompt}\n\nRespond strictly with valid JSON matching the requested structure.`
      : prompt;

    const { result, attempts } = await withRetry(
      async () => {
        const res = await this.fetchFn(`${this.baseUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.chatModel,
            prompt: effectivePrompt,
            system: options?.systemInstruction,
            stream: false,
            ...(schema ? { format: 'json' } : {}),
          }),
          signal: AbortSignal.timeout(30_000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Ollama HTTP ${res.status}: ${errText || res.statusText}`);
        }

        const data = (await res.json()) as { response?: string };
        const text = (data.response ?? '').trim();
        if (!text) {
          throw new Error('Ollama returned an empty response');
        }
        const parsed = schema ? parseAndValidateJson(text, schema) : undefined;
        return { text, parsed };
      },
      {
        maxAttempts: options?.maxRetries ?? 3,
        onRetry: (attempt, err, delayMs) => {
          this.logger?.warn('llm:ollama', `Retrying Ollama generate (attempt ${attempt})`, {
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
    const { result, attempts } = await withRetry(async () => {
      const res = await this.fetchFn(`${this.baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.embedModel,
          input: text,
        }),
        signal: AbortSignal.timeout(20_000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Ollama embed HTTP ${res.status}: ${errText || res.statusText}`);
      }

      const data = (await res.json()) as { embeddings?: number[][]; embedding?: number[] };
      const vector = data.embeddings?.[0] ?? data.embedding;
      if (!Array.isArray(vector) || vector.length === 0) {
        throw new Error('Ollama embed returned an empty vector');
      }
      return vector;
    });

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
    try {
      const tagsRes = await this.fetchFn(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      if (!tagsRes.ok) {
        return {
          provider: this.id,
          ok: false,
          latencyMs: Date.now() - started,
          model: this.chatModel,
          message: `Ollama responded with HTTP ${tagsRes.status} at ${this.baseUrl}`,
        };
      }

      const data = (await tagsRes.json()) as { models?: Array<{ name: string }> };
      const installedModels = (data.models ?? []).map((m) => m.name);
      const hasChatModel = installedModels.some(
        (m) => m === this.chatModel || m.startsWith(`${this.chatModel}:`)
      );

      if (!hasChatModel) {
        return {
          provider: this.id,
          ok: true,
          latencyMs: Date.now() - started,
          model: this.chatModel,
          message: `Reachable at ${this.baseUrl}. Installed models: ${
            installedModels.length ? installedModels.join(', ') : 'none'
          }. Pull "${this.chatModel}" with: ollama pull ${this.chatModel}`,
        };
      }

      return {
        provider: this.id,
        ok: true,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message: `Connected to Ollama at ${this.baseUrl}. Model "${this.chatModel}" is installed and ready.`,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        provider: this.id,
        ok: false,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message: `Could not reach local Ollama daemon at ${this.baseUrl} (${detail}). Start Ollama locally with "ollama serve".`,
      };
    }
  }
}
