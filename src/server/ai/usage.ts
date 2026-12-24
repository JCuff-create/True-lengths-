import type { AiTokenUsage } from './types';

export function verifiedTokenUsage(usage: unknown): AiTokenUsage | null {
  if (!usage || typeof usage !== 'object') return null;
  const inputTokens = Number((usage as { inputTokens?: unknown }).inputTokens);
  const outputTokens = Number((usage as { outputTokens?: unknown }).outputTokens);
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(outputTokens)) return null;
  if (inputTokens < 1 || outputTokens < 1) return null;
  return { inputTokens, outputTokens };
}

export function usageFromProviderCounts(inputTokens: unknown, outputTokens: unknown): AiTokenUsage | undefined {
  return verifiedTokenUsage({
    inputTokens: Number(inputTokens),
    outputTokens: Number(outputTokens),
  }) || undefined;
}
