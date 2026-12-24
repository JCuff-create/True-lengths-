export type AiProviderId = 'openai' | 'gemini';

export type AiChatTurn = { role: 'user' | 'assistant'; text: string };

export type AiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high';

export type AiGenerateRequest = {
  model: string;
  instructions: string;
  input: AiChatTurn[];
  maxOutputTokens: number;
  reasoningEffort: AiReasoningEffort;
  signal: AbortSignal;
};

export type AiTokenUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type AiGenerateResult = {
  text: string;
  usage?: AiTokenUsage;
};

export type AiGenerate = (request: AiGenerateRequest) => Promise<AiGenerateResult>;

export type AiProvider = {
  id: AiProviderId;
  model: string;
  configured: boolean;
  generate: AiGenerate | null;
};
