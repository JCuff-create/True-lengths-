import type { RequestHandler } from 'express';
import { AiAccessError, AI_MAX_CONTENT_BYTES, AI_MAX_SYSTEM_BYTES, withAiDeadline, type AiAccess, type AiActor } from './aiAccess';
import { DEFAULT_GEMINI_MODEL } from './ai/config';
import { answerCustomerFaq, isCacheableCustomerPrompt } from './ai/faq';
import type { CustomerKnowledge, SalonKnowledge } from './ai/knowledge';
import { customerInstruction, ownerInstruction } from './ai/prompts';
import { boundConversation, estimateTokens, sanitizeUntrustedText } from './ai/sanitize';
import type { AiBudget } from './ai/budget';
import type { SalonResponseCache } from './ai/cache';
import type { AiGenerate, AiGenerateRequest, AiReasoningEffort } from './ai/types';
import { estimateReservationMicros, type AiRuntimeConfig } from './ai/config';

export { DEFAULT_GEMINI_MODEL };
const MAX_PROMPT_LENGTH = 8000;
const DEFAULT_HISTORY_MESSAGES = 6;

export function assistantConfiguration(env: Record<string, string | undefined>) {
  const key = env.GEMINI_API_KEY?.trim();
  return {
    apiKey: key && key !== 'MY_GEMINI_API_KEY' ? key : undefined,
    model: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
  };
}

const DEFAULT_SUGGESTIONS = {
  customer: ['How can I protect my hair between appointments?', 'Which salon service fits my needs?', 'How can I prepare for my appointment?'],
  owner: ['Summarize the available revenue data', 'Suggest ways to improve client retention', 'What additional data would help this analysis?'],
};

type AssistantKind = 'customer' | 'owner';

export function parseAssistantReply(text: string, kind: AssistantKind) {
  const sanitized = sanitizeUntrustedText(text, 4000);
  const marker = 'SUGGESTED_FOLLOWUPS:';
  const index = sanitized.indexOf(marker);
  const cleanText = (index < 0 ? sanitized : sanitized.slice(0, index)).trim();
  if (!cleanText) throw new Error('Empty model response');
  let suggestions = DEFAULT_SUGGESTIONS[kind];
  if (index >= 0) {
    try {
      const parsed: unknown = JSON.parse(sanitized.slice(index + marker.length).trim());
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
          .map((entry) => sanitizeUntrustedText(entry, 200)).filter(Boolean).slice(0, 3);
        if (valid.length) suggestions = valid;
      }
    } catch { /* Reply text remains usable if follow-up formatting is malformed. */ }
  }
  return { text: cleanText, suggestions };
}

function conversationTurns(history: unknown, prompt: string, maxHistory: number) {
  const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  if (Array.isArray(history)) {
    for (const entry of history.slice(-maxHistory)) {
      if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) continue;
      if (entry.sender !== 'user' && entry.sender !== 'assistant') continue;
      if (turns.length === 0 && entry.sender === 'assistant') continue;
      turns.push({ role: entry.sender, text: entry.text.slice(0, 2000) });
    }
  }
  turns.push({ role: 'user', text: prompt });
  return turns;
}

export function assistantFailure(error: unknown) {
  const source = error as { status?: number; code?: number | string; name?: string; error?: { code?: string } } | undefined;
  const status = source?.status ?? (typeof source?.code === 'number' ? source.code : undefined);
  const providerCode = typeof source?.code === 'string' ? source.code : source?.error?.code;
  if (status === 402 || providerCode === 'insufficient_quota' || providerCode === 'billing_hard_limit_reached') {
    return { status: 503, code: 'AI_BILLING_EXHAUSTED', message: 'The AI service has no remaining credits. Basic salon questions are still available.' };
  }
  if (status === 429) return { status: 429, code: 'AI_RATE_LIMITED', message: 'The AI service has reached its request limit. Please try again later.' };
  if (status === 400) return { status: 503, code: 'AI_CONFIGURATION_ERROR', message: 'The AI service configuration was rejected. Please contact salon support.' };
  if (status === 401 || status === 403) return { status: 503, code: 'AI_CREDENTIALS_REJECTED', message: 'The AI service could not verify its configuration. Please contact salon support.' };
  if (status === 404) return { status: 503, code: 'AI_MODEL_UNAVAILABLE', message: 'The configured AI model is unavailable. Please contact salon support.' };
  if (source?.name === 'AbortError' || source?.name === 'TimeoutError' || status === 408 || status === 504) {
    return { status: 504, code: 'AI_TIMEOUT', message: 'The AI service took too long to respond. Please try again.' };
  }
  return { status: 502, code: 'AI_UNAVAILABLE', message: 'The AI assistant is temporarily unavailable. Please try again shortly.' };
}

export type AssistantHandlerOptions = {
  model: string;
  generate: AiGenerate | null;
  access: AiAccess;
  knowledge?: SalonKnowledge;
  cache?: SalonResponseCache;
  budget?: AiBudget;
  reasoningEffort?: AiReasoningEffort;
  maxOutputTokens?: number;
  maxInputTokens?: number;
  maxHistoryMessages?: number;
  runtime?: Pick<AiRuntimeConfig, 'maxInputTokens' | 'maxOutputTokens' | 'inputUsdPerMillion' | 'outputUsdPerMillion'>;
};

async function customerFacts(options: AssistantHandlerOptions, actor: AiActor, signal: AbortSignal): Promise<CustomerKnowledge | undefined> {
  if (!options.knowledge || actor.role === 'owner') return undefined;
  return options.knowledge.customer(actor, signal);
}

export function createAssistantHandler(kind: AssistantKind, options: AssistantHandlerOptions): RequestHandler {
  const maxOutputTokens = options.maxOutputTokens ?? 1024;
  const maxInputTokens = options.maxInputTokens ?? 4000;
  const maxHistoryMessages = options.maxHistoryMessages ?? DEFAULT_HISTORY_MESSAGES;
  const reasoningEffort = options.reasoningEffort ?? 'low';
  return async (req, res) => {
    try {
      const reply = await withAiDeadline(async (signal) => {
        const actor = await options.access.authorize(req.header('authorization'), kind === 'owner', signal);
        const { prompt, history } = req.body ?? {};
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) {
          throw new AiAccessError(400, 'INVALID_PROMPT', 'Enter a question of 8,000 characters or fewer.');
        }
        const trimmed = prompt.trim();
        const facts = kind === 'customer' ? await customerFacts(options, actor, signal) : undefined;
        if (kind === 'customer' && facts) {
          const faq = answerCustomerFaq(trimmed, facts);
          if (faq) return { text: faq.text, suggestions: faq.suggestions };
          if (options.cache && isCacheableCustomerPrompt(trimmed) && (!Array.isArray(history) || history.length <= 1)) {
            const cached = await options.cache.get(actor.salonId, trimmed);
            if (cached) return cached;
          }
        }
        if (!options.generate) {
          if (kind === 'customer' && facts) {
            return {
              text: 'The AI assistant is unavailable right now. You can still ask about services, prices, hours, booking, stylists, or your appointments, and you can use Home, Book, My Appointments, Gallery, and Loyalty.',
              suggestions: DEFAULT_SUGGESTIONS.customer,
            };
          }
          throw new AiAccessError(503, 'AI_NOT_CONFIGURED', 'The AI assistant has not been connected yet. Please contact salon support.');
        }
        const retainedTurns = conversationTurns(history, trimmed, Math.max(maxHistoryMessages, 12));
        const contentBytes = Buffer.byteLength(JSON.stringify(retainedTurns), 'utf8');
        if (contentBytes > AI_MAX_CONTENT_BYTES) throw new AiAccessError(413, 'AI_INPUT_TOO_LARGE', 'This conversation is too long. Start a new chat.');
        const turns = boundConversation(conversationTurns(history, trimmed, maxHistoryMessages), maxInputTokens);
        await options.access.reserve(actor, contentBytes + AI_MAX_SYSTEM_BYTES + maxOutputTokens, signal);
        const reservation = options.budget && options.runtime
          ? await options.budget.reserve(actor, estimateReservationMicros({ ...options.runtime, maxInputTokens, maxOutputTokens }), signal)
          : undefined;
        const businessData = kind === 'owner' ? await options.access.businessData(actor, signal) : undefined;
        const compactFacts = facts ? {
          salonName: facts.salonName,
          hoursNote: facts.hoursNote,
          services: facts.services.slice(0, 40).map(({ name, category, price, durationMinutes }) => ({ name, category, price, durationMinutes })),
          stylists: facts.stylists.slice(0, 20).map(({ name, roleTitle, specialties }) => ({ name, roleTitle, specialties })),
          appointments: facts.appointments.slice(0, 8),
        } : { note: 'No verified catalog was loaded for this request.' };
        const systemInstruction = kind === 'customer' ? customerInstruction(compactFacts) : ownerInstruction(businessData);
        if (Buffer.byteLength(systemInstruction, 'utf8') > AI_MAX_SYSTEM_BYTES) throw new AiAccessError(413, 'AI_INPUT_TOO_LARGE', 'The analysis context is too large.');
        if (estimateTokens(systemInstruction) + turns.reduce((sum, turn) => sum + estimateTokens(turn.text), 0) > maxInputTokens + 1500) {
          throw new AiAccessError(413, 'AI_INPUT_TOO_LARGE', 'This conversation is too long. Start a new chat.');
        }
        signal.throwIfAborted();
        const request: AiGenerateRequest = {
          model: options.model,
          instructions: systemInstruction,
          input: turns,
          maxOutputTokens,
          reasoningEffort,
          signal,
        };
        try {
          const response = await options.generate(request);
          signal.throwIfAborted();
          const parsed = parseAssistantReply(response.text ?? '', kind);
          if (reservation && options.budget) {
            await options.budget.record(actor, reservation, response.usage || {
              inputTokens: estimateTokens(systemInstruction) + turns.reduce((sum, turn) => sum + estimateTokens(turn.text), 0),
              outputTokens: estimateTokens(parsed.text),
            });
          }
          if (kind === 'customer' && options.cache && facts && isCacheableCustomerPrompt(trimmed) && (!Array.isArray(history) || history.length <= 1)) {
            await options.cache.set(actor.salonId, trimmed, parsed).catch(() => undefined);
          }
          return parsed;
        } catch (error) {
          if (kind === 'customer' && facts) {
            const faq = answerCustomerFaq(trimmed, facts);
            if (faq) return { text: faq.text, suggestions: faq.suggestions };
            return {
              text: 'The AI assistant is unavailable right now. You can still ask about services, prices, hours, booking, stylists, or your appointments, and you can use Home, Book, My Appointments, Gallery, and Loyalty.',
              suggestions: DEFAULT_SUGGESTIONS.customer,
            };
          }
          throw error;
        }
      }, options.access.timeoutMs);
      res.json(reply);
    } catch (error) {
      if (error instanceof AiAccessError) {
        if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
      }
      const failure = assistantFailure(error);
      console.error(`AI ${kind}: ${failure.code}`);
      res.status(failure.status).json({ error: { code: failure.code, message: failure.message } });
    }
  };
}
