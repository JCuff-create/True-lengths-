const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-]+\b/gi,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
];

export function sanitizeUntrustedText(value: string, maxLength = 4000) {
  let text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = text.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<\/?[^>]+>/g, '');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]');
  return text.trim().slice(0, maxLength);
}

export function estimateTokens(text: string) {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 4));
}

export function boundConversation(turns: Array<{ role: 'user' | 'assistant'; text: string }>, maxInputTokens: number) {
  const bounded = turns.map((turn) => ({ role: turn.role, text: turn.text.slice(0, 2000) }));
  while (bounded.length > 1 && bounded.reduce((sum, turn) => sum + estimateTokens(turn.text), 0) > maxInputTokens) {
    bounded.shift();
  }
  return bounded;
}

const SENSITIVE_FIELD_NAMES = [
  'password', 'token', 'authorization', 'refreshToken', 'idToken', 'apiKey',
  'cardNumber', 'cvc', 'cvv', 'paymentMethod', 'giftCardCode', 'secret',
];

export function omitSensitiveFields<T extends Record<string, unknown>>(record: T) {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (SENSITIVE_FIELD_NAMES.some((name) => key.toLowerCase().includes(name.toLowerCase()))) continue;
    cleaned[key] = value;
  }
  return cleaned;
}
