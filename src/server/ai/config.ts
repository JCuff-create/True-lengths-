import type { AiProviderId, AiReasoningEffort } from './types';

export const DEFAULT_AI_PROVIDER: AiProviderId = 'openai';
export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
export const DEFAULT_REASONING_EFFORT: AiReasoningEffort = 'low';
export const DEFAULT_MAX_INPUT_TOKENS = 4000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
export const DEFAULT_MAX_HISTORY_MESSAGES = 6;
export const DEFAULT_CACHE_TTL_SECONDS = 900;

// GPT-6 Luna standard short-context rates published by OpenAI: $0.10 / $0.50 per 1M tokens.
export const DEFAULT_INPUT_USD_PER_MILLION = 0.10;
export const DEFAULT_OUTPUT_USD_PER_MILLION = 0.50;
export const DEFAULT_USER_MONTHLY_SPEND_CENTS = 100;
export const DEFAULT_SALON_MONTHLY_SPEND_CENTS = 500;
export const DEFAULT_APP_MONTHLY_SPEND_CENTS = 10000;
export const GLOBAL_BUDGET_ALERT_PERCENTS = [50, 75, 90] as const;

const PLACEHOLDER_KEYS = new Set(['', 'MY_OPENAI_API_KEY', 'MY_GEMINI_API_KEY']);
const PROVIDERS = new Set<AiProviderId>(['openai', 'gemini']);
const EFFORTS = new Set<AiReasoningEffort>(['none', 'minimal', 'low', 'medium', 'high']);

export type AiRuntimeConfig = {
  provider: AiProviderId;
  fallbackProvider: AiProviderId | null;
  openaiModel: string;
  geminiModel: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  openaiSecretResource?: string;
  geminiSecretResource?: string;
  reasoningEffort: AiReasoningEffort;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxHistoryMessages: number;
  cacheTtlSeconds: number;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  userMonthlySpendCents: number;
  salonMonthlySpendCents: number;
  appMonthlySpendCents: number;
};

function readKey(value: string | undefined) {
  const key = value?.trim();
  return key && !PLACEHOLDER_KEYS.has(key) ? key : undefined;
}

function readPositiveInt(env: Record<string, string | undefined>, key: string, fallback: number, maximum: number) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`Invalid server setting: ${key}`);
  }
  return value;
}

function readNonNegativeNumber(env: Record<string, string | undefined>, key: string, fallback: number, maximum: number) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > maximum) throw new Error(`Invalid server setting: ${key}`);
  return value;
}

function readProvider(value: string | undefined, fallback: AiProviderId | null): AiProviderId | null {
  if (value === undefined || value.trim() === '') return fallback;
  const provider = value.trim().toLowerCase();
  if (!PROVIDERS.has(provider as AiProviderId)) throw new Error('Invalid server setting: AI_PROVIDER');
  return provider as AiProviderId;
}

export function aiRuntimeConfiguration(env: Record<string, string | undefined>): AiRuntimeConfig {
  const provider = readProvider(env.AI_PROVIDER, DEFAULT_AI_PROVIDER);
  if (!provider) throw new Error('Invalid server setting: AI_PROVIDER');
  const fallbackRaw = env.AI_FALLBACK_PROVIDER?.trim().toLowerCase();
  let fallbackProvider: AiProviderId | null = null;
  if (fallbackRaw) {
    if (!PROVIDERS.has(fallbackRaw as AiProviderId)) throw new Error('Invalid server setting: AI_FALLBACK_PROVIDER');
    if (fallbackRaw === provider) throw new Error('Invalid server setting: AI_FALLBACK_PROVIDER');
    fallbackProvider = fallbackRaw as AiProviderId;
  }
  const effortRaw = (env.OPENAI_REASONING_EFFORT?.trim().toLowerCase() || DEFAULT_REASONING_EFFORT) as AiReasoningEffort;
  if (!EFFORTS.has(effortRaw)) throw new Error('Invalid server setting: OPENAI_REASONING_EFFORT');
  return {
    provider,
    fallbackProvider,
    openaiModel: env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL,
    geminiModel: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    openaiApiKey: readKey(env.OPENAI_API_KEY),
    geminiApiKey: readKey(env.GEMINI_API_KEY),
    openaiSecretResource: env.OPENAI_API_KEY_SECRET?.trim() || undefined,
    geminiSecretResource: env.GEMINI_API_KEY_SECRET?.trim() || undefined,
    reasoningEffort: effortRaw,
    maxInputTokens: readPositiveInt(env, 'AI_MAX_INPUT_TOKENS', DEFAULT_MAX_INPUT_TOKENS, 32000),
    maxOutputTokens: readPositiveInt(env, 'AI_MAX_OUTPUT_TOKENS', DEFAULT_MAX_OUTPUT_TOKENS, 4096),
    maxHistoryMessages: readPositiveInt(env, 'AI_MAX_HISTORY_MESSAGES', DEFAULT_MAX_HISTORY_MESSAGES, 12),
    cacheTtlSeconds: readPositiveInt(env, 'AI_CACHE_TTL_SECONDS', DEFAULT_CACHE_TTL_SECONDS, 86400),
    inputUsdPerMillion: readNonNegativeNumber(env, 'AI_INPUT_USD_PER_MILLION', DEFAULT_INPUT_USD_PER_MILLION, 1000),
    outputUsdPerMillion: readNonNegativeNumber(env, 'AI_OUTPUT_USD_PER_MILLION', DEFAULT_OUTPUT_USD_PER_MILLION, 1000),
    userMonthlySpendCents: readPositiveInt(env, 'AI_USER_MONTHLY_SPEND_CENTS', DEFAULT_USER_MONTHLY_SPEND_CENTS, 10_000_000),
    salonMonthlySpendCents: readPositiveInt(env, 'AI_SALON_MONTHLY_SPEND_CENTS', DEFAULT_SALON_MONTHLY_SPEND_CENTS, 10_000_000),
    appMonthlySpendCents: readPositiveInt(env, 'AI_APP_MONTHLY_SPEND_CENTS', DEFAULT_APP_MONTHLY_SPEND_CENTS, 100_000_000),
  };
}

export function estimateCostMicros(usage: { inputTokens: number; outputTokens: number }, config: Pick<AiRuntimeConfig, 'inputUsdPerMillion' | 'outputUsdPerMillion'>) {
  const input = Math.max(0, usage.inputTokens) * config.inputUsdPerMillion;
  const output = Math.max(0, usage.outputTokens) * config.outputUsdPerMillion;
  return Math.ceil(input + output);
}

export function estimateReservationMicros(config: Pick<AiRuntimeConfig, 'maxInputTokens' | 'maxOutputTokens' | 'inputUsdPerMillion' | 'outputUsdPerMillion'>) {
  // Reserve a conservative ceiling, including a low-effort reasoning buffer billed as output.
  return estimateCostMicros({
    inputTokens: config.maxInputTokens,
    outputTokens: config.maxOutputTokens * 2,
  }, config);
}

export function selectedModel(config: AiRuntimeConfig) {
  return config.provider === 'openai' ? config.openaiModel : config.geminiModel;
}
