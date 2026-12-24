import { createGeminiGenerate } from './geminiProvider';
import { createOpenAiGenerate } from './openaiProvider';
import { resolveConfiguredSecret } from './secrets';
import { selectedModel, type AiRuntimeConfig } from './config';
import type { AiProvider, AiProviderId } from './types';

export type ResolvedAiRuntime = AiRuntimeConfig & {
  active: AiProvider;
};

async function keyFor(provider: AiProviderId, config: AiRuntimeConfig) {
  if (provider === 'openai') {
    return resolveConfiguredSecret({ envValue: config.openaiApiKey, secretResource: config.openaiSecretResource });
  }
  return resolveConfiguredSecret({ envValue: config.geminiApiKey, secretResource: config.geminiSecretResource });
}

function buildProvider(id: AiProviderId, model: string, apiKey: string | undefined): AiProvider {
  if (!apiKey) return { id, model, configured: false, generate: null };
  return {
    id,
    model,
    configured: true,
    generate: id === 'openai' ? createOpenAiGenerate(apiKey) : createGeminiGenerate(apiKey),
  };
}

export async function resolveAiRuntime(config: AiRuntimeConfig): Promise<ResolvedAiRuntime> {
  const primaryKey = await keyFor(config.provider, config).catch(() => undefined);
  const primary = buildProvider(config.provider, selectedModel(config), primaryKey);
  if (primary.configured || !config.fallbackProvider) {
    return { ...config, openaiApiKey: undefined, geminiApiKey: undefined, active: primary };
  }
  // Paid fallback is used only when AI_FALLBACK_PROVIDER is set explicitly.
  const fallbackKey = await keyFor(config.fallbackProvider, config).catch(() => undefined);
  const fallbackModel = config.fallbackProvider === 'openai' ? config.openaiModel : config.geminiModel;
  const fallback = buildProvider(config.fallbackProvider, fallbackModel, fallbackKey);
  return { ...config, openaiApiKey: undefined, geminiApiKey: undefined, active: fallback.configured ? fallback : primary };
}

export function selectProviderWithoutFallback(config: AiRuntimeConfig, keys: { openai?: string; gemini?: string }): AiProvider {
  const model = selectedModel(config);
  const apiKey = config.provider === 'openai' ? keys.openai : keys.gemini;
  return buildProvider(config.provider, model, apiKey);
}
