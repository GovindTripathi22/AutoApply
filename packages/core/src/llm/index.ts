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
