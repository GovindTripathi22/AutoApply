import { z } from 'zod';
import type {
  LlmEmbedResult,
  LlmGenerateResult,
  LlmTestConnectionResult,
} from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import { parseAndValidateJson, withRetry } from './retry';
import type { LlmGenerateOptions, LlmProvider } from './types';

export interface GroqProviderConfig {
  apiKey: string | null;
  chatModel: string;
  fetchFn?: typeof fetch;
  logger?: StructuredLogger;
}

export class GroqLlmProvider implements LlmProvider {
  readonly id = 'groq' as const;
  readonly displayName = 'Groq (Free Tier)';
  private readonly apiKey: string | null;
  private readonly chatModel: string;
  private readonly fetchFn: typeof fetch;
  private readonly logger?: StructuredLogger;

  constructor(config: GroqProviderConfig) {
    this.apiKey = config.apiKey;
    this.chatModel = config.chatModel || 'llama-3.3-70b-versatile';
    this.fetchFn = config.fetchFn ?? fetch;
    this.logger = config.logger;
  }

  async generate<T = unknown>(
    prompt: string,
    schema?: z.ZodType<T>,
    options?: LlmGenerateOptions
  ): Promise<LlmGenerateResult & { parsed?: T }> {
    if (!this.apiKey) {
      throw new Error(
        'Groq API key is not configured. Set GROQ_API_KEY in environment or Electron safeStorage.'
      );
    }

    const started = Date.now();
    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (options?.systemInstruction) {
      messages.push({ role: 'system', content: options.systemInstruction });
    }
    messages.push({
      role: 'user',
      content: schema ? `${prompt}\n\nReturn strictly valid JSON.` : prompt,
    });

    const { result, attempts } = await withRetry(
      async () => {
        const res = await this.fetchFn('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.chatModel,
            messages,
            temperature: 0.2,
            ...(schema ? { response_format: { type: 'json_object' } } : {}),
          }),
          signal: AbortSignal.timeout(25_000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Groq HTTP ${res.status}: ${errText || res.statusText}`);
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = (data.choices?.[0]?.message?.content ?? '').trim();
        if (!text) {
          throw new Error('Groq returned an empty response');
        }
        const parsed = schema ? parseAndValidateJson(text, schema) : undefined;
        return { text, parsed };
      },
      {
        maxAttempts: options?.maxRetries ?? 3,
        onRetry: (attempt, err, delayMs) => {
          this.logger?.warn('llm:groq', `Retrying Groq generate (attempt ${attempt})`, {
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

  async embed(_text: string): Promise<LlmEmbedResult> {
    throw new Error(
      'Groq does not expose a free-tier text embedding endpoint. Use Ollama (nomic-embed-text) or Gemini (gemini-embedding-2) for embeddings.'
    );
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
          'No GROQ_API_KEY configured in environment or Electron safeStorage. Add GROQ_API_KEY to test Groq.',
      };
    }

    try {
      const pingSchema = z.object({
        status: z.string(),
        provider: z.string(),
      });
      const res = await this.generate(
        'Return a JSON object with {"status":"ok","provider":"groq"}.',
        pingSchema,
        { maxRetries: 2 }
      );
      return {
        provider: this.id,
        ok: true,
        latencyMs: Date.now() - started,
        model: this.chatModel,
        message: `Connected to Groq (${this.chatModel}) with schema-validated JSON output.`,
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
