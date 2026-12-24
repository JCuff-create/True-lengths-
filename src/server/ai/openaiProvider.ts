import OpenAI from 'openai';
import type { AiGenerate, AiGenerateRequest, AiGenerateResult } from './types';
import { usageFromProviderCounts } from './usage';

export function createOpenAiGenerate(apiKey: string, timeoutMs = 25000): AiGenerate {
  const client = new OpenAI({ apiKey, timeout: timeoutMs, maxRetries: 0 });
  return async (request: AiGenerateRequest): Promise<AiGenerateResult> => {
    const response = await client.responses.create({
      model: request.model,
      instructions: request.instructions,
      input: request.input.map((turn) => ({ role: turn.role, content: turn.text })),
      max_output_tokens: request.maxOutputTokens,
      reasoning: { effort: request.reasoningEffort },
      store: false,
    }, { signal: request.signal });
    const text = typeof response.output_text === 'string' ? response.output_text : '';
    const reasoningTokens = Number(response.usage?.output_tokens_details?.reasoning_tokens) || 0;
    const reportedOutput = Number(response.usage?.output_tokens);
    const outputTokens = Number.isSafeInteger(reportedOutput) && reportedOutput > 0
      ? reportedOutput
      : reasoningTokens;
    return {
      text,
      usage: usageFromProviderCounts(response.usage?.input_tokens, outputTokens),
    };
  };
}
