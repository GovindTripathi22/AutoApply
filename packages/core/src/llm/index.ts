import type { LlmProviderId } from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import type { SettingsStore } from '../settings';
import { GeminiLlmProvider } from './gemini';
import { GroqLlmProvider } from './groq';
import { OllamaLlmProvider } from './ollama';
import type { LlmProvider } from './types';

export * from './types';
export * from './retry';
export * from './ollama';
export * from './gemini';
export * from './groq';
export * from './slmService';

export function createLlmProvider(
  providerId: LlmProviderId,
  settingsStore: SettingsStore,
  options?: {
    logger?: StructuredLogger;
    ollamaBaseUrlOverride?: string;
    modelOverride?: string;
    fetchFn?: typeof fetch;
  }
): LlmProvider {
  const settings = settingsStore.getSettings();

  switch (providerId) {
    case 'ollama':
      return new OllamaLlmProvider({
        baseUrl: options?.ollamaBaseUrlOverride ?? settings.ollamaBaseUrl,
        chatModel: options?.modelOverride ?? settings.ollamaChatModel,
        embedModel: settings.ollamaEmbedModel,
        fetchFn: options?.fetchFn,
        logger: options?.logger,
      });
    case 'gemini':
      return new GeminiLlmProvider({
        apiKey: settingsStore.getSecret('gemini_api_key'),
        chatModel: options?.modelOverride ?? settings.geminiModel,
        embedModel: settings.geminiEmbedModel,
        logger: options?.logger,
      });
    case 'groq':
      return new GroqLlmProvider({
        apiKey: settingsStore.getSecret('groq_api_key'),
        chatModel: options?.modelOverride ?? settings.groqModel,
        fetchFn: options?.fetchFn,
        logger: options?.logger,
      });
  }
}

const ollamaReachabilityCache = new Map<string, { ok: boolean; checkedAt: number }>();

export async function isOllamaReachable(
  baseUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  const now = Date.now();
  const cached = ollamaReachabilityCache.get(cleanUrl);
  if (cached && now - cached.checkedAt < 15_000) {
    return cached.ok;
  }
  try {
    const res = await fetchFn(`${cleanUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(450),
    });
    ollamaReachabilityCache.set(cleanUrl, { ok: res.ok, checkedAt: now });
    return res.ok;
  } catch {
    ollamaReachabilityCache.set(cleanUrl, { ok: false, checkedAt: now });
    return false;
  }
}

/**
 * Resolves the active LLM provider when reachable; if the configured provider
 * (e.g. local Ollama) is unavailable, seamlessly falls back to server-side
 * Gemini (gemini-4-hydrogen) or Groq when an API key is configured.
 */
export async function resolveReadyLlmProvider(
  settingsStore: SettingsStore,
  options?: {
    logger?: StructuredLogger;
    fetchFn?: typeof fetch;
  }
): Promise<LlmProvider | null> {
  const settings = settingsStore.getSettings();
  const geminiKey = settingsStore.getSecret('gemini_api_key');
  const groqKey = settingsStore.getSecret('groq_api_key');

  if (settings.activeProvider === 'gemini' && geminiKey) {
    return createLlmProvider('gemini', settingsStore, options);
  }
  if (settings.activeProvider === 'groq' && groqKey) {
    return createLlmProvider('groq', settingsStore, options);
  }
  if (settings.activeProvider === 'ollama') {
    const ok = await isOllamaReachable(settings.ollamaBaseUrl, options?.fetchFn ?? fetch);
    if (ok) {
      return createLlmProvider('ollama', settingsStore, options);
    }
  }

  // Seamless fallback to Gemini free-tier / server key, then Groq
  if (geminiKey) {
    return createLlmProvider('gemini', settingsStore, options);
  }
  if (groqKey) {
    return createLlmProvider('groq', settingsStore, options);
  }
  return null;
}

