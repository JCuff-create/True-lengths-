import { GoogleGenAI } from '@google/genai';
import type { AiGenerate, AiGenerateRequest, AiGenerateResult } from './types';

export function createGeminiGenerate(apiKey: string, timeoutMs = 25000): AiGenerate {
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } },
  });
  return async (request: AiGenerateRequest): Promise<AiGenerateResult> => {
    const response = await client.models.generateContent({
      model: request.model,
      contents: request.input.map((turn) => ({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.text }],
      })),
      config: {
        systemInstruction: request.instructions,
        abortSignal: request.signal,
        maxOutputTokens: request.maxOutputTokens,
      },
    });
    const usage = (response as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }).usageMetadata;
    return {
      text: response.text ?? '',
      usage: {
        inputTokens: Number(usage?.promptTokenCount) || 0,
        outputTokens: Number(usage?.candidatesTokenCount) || 0,
      },
    };
  };
}
