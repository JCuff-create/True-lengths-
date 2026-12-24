import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { aiRuntimeConfiguration, estimateCostMicros, estimateReservationMicros, DEFAULT_OPENAI_MODEL } from '../src/server/ai/config';
import { selectProviderWithoutFallback } from '../src/server/ai/provider';
import { answerCustomerFaq } from '../src/server/ai/faq';
import { sanitizeUntrustedText, boundConversation } from '../src/server/ai/sanitize';
import { createAssistantHandler } from '../src/server/assistant';
import { assistantFailure } from '../src/server/assistant';
import { normalizeSecretResource } from '../src/server/ai/secrets';
import type { CustomerKnowledge } from '../src/server/ai/knowledge';
import { readFileSync } from 'node:fs';

const knowledge: CustomerKnowledge = {
  salonName: 'Fixture Salon',
  hoursNote: 'Published hours come from each active stylist’s stored weekly availability. Open times still have to be confirmed in Book.',
  services: [{ name: 'Silk Press', category: 'Silk Press', price: 75, durationMinutes: 90, description: 'Smooth finish' }],
  stylists: [{ name: 'Amina', roleTitle: 'Master Stylist', specialties: ['Silk Press'], hours: ['Monday: 9:00 AM–5:00 PM'] }],
  appointments: [{ date: '2026-12-22', time: '10:00 AM', serviceName: 'Silk Press', stylistName: 'Amina', status: 'upcoming' }],
};

test('default runtime selects OpenAI gpt-6-luna with low reasoning and no automatic paid fallback', () => {
  const config = aiRuntimeConfiguration({});
  assert.equal(config.provider, 'openai');
  assert.equal(config.openaiModel, DEFAULT_OPENAI_MODEL);
  assert.equal(config.reasoningEffort, 'low');
  assert.equal(config.fallbackProvider, null);
  const selected = selectProviderWithoutFallback(config, { gemini: 'gemini-fixture-key' });
  assert.equal(selected.id, 'openai');
  assert.equal(selected.configured, false);
});

test('Gemini remains available only when explicitly selected', () => {
  const config = aiRuntimeConfiguration({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'gemini-fixture-key' });
  const selected = selectProviderWithoutFallback(config, { gemini: config.geminiApiKey });
  assert.equal(selected.id, 'gemini');
  assert.equal(selected.configured, true);
  assert.equal(selected.model, 'gemini-flash-latest');
});

test('placeholder OpenAI keys are treated as missing credentials', () => {
  assert.equal(aiRuntimeConfiguration({ OPENAI_API_KEY: 'MY_OPENAI_API_KEY' }).openaiApiKey, undefined);
  assert.equal(selectProviderWithoutFallback(aiRuntimeConfiguration({ OPENAI_API_KEY: '' }), {}).configured, false);
});

test('explicit fallback provider is accepted and identical fallback is rejected', () => {
  assert.equal(aiRuntimeConfiguration({ AI_FALLBACK_PROVIDER: 'gemini' }).fallbackProvider, 'gemini');
  assert.throws(() => aiRuntimeConfiguration({ AI_FALLBACK_PROVIDER: 'openai' }), /AI_FALLBACK_PROVIDER/);
});

test('token and spend estimates use configured Luna rates', () => {
  const config = aiRuntimeConfiguration({});
  assert.equal(estimateCostMicros({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, config), 600_000);
  assert(estimateReservationMicros(config) > 0);
});

test('FAQ answers verified prices, hours, booking, stylists, navigation and the caller’s appointments', () => {
  assert.match(answerCustomerFaq('How much is a silk press?', knowledge)!.text, /\$75/);
  assert.match(answerCustomerFaq('What are your hours?', knowledge)!.text, /Monday: 9:00 AM/);
  assert.match(answerCustomerFaq('How do I book?', knowledge)!.text, /cannot invent openings/);
  assert.match(answerCustomerFaq('Which stylist should I book?', knowledge)!.text, /Amina/);
  assert.match(answerCustomerFaq('Where is loyalty?', knowledge)!.text, /Loyalty/);
  const mine = answerCustomerFaq('When is my appointment?', knowledge)!;
  assert.match(mine.text, /2026-12-22/);
  assert.equal(mine.cacheable, false);
  assert.equal(answerCustomerFaq('How should I moisturize 4C hair overnight?', knowledge), null);
  assert.equal(answerCustomerFaq('Which salon service fits my needs?', knowledge), null);
  assert.equal(answerCustomerFaq('How can I prepare for my appointment?', knowledge), null);
  assert.equal(answerCustomerFaq('How much does it cost to care for 4C hair after a silk press?', knowledge), null);
});

test('default monthly budgets keep the $100 global cap and a $5 salon pilot cap', () => {
  const config = aiRuntimeConfiguration({});
  assert.equal(config.appMonthlySpendCents, 10000);
  assert.equal(config.salonMonthlySpendCents, 500);
  assert.equal(config.userMonthlySpendCents, 100);
});

test('FAQ never invents catalog facts when verified data is missing', () => {
  const empty = { ...knowledge, services: [], stylists: [], appointments: [] };
  assert.match(answerCustomerFaq('What services do you offer?', empty)!.text, /unavailable/);
  assert.match(answerCustomerFaq('When is my appointment?', empty)!.text, /No appointments are recorded/);
});

test('response sanitizer strips markup and secret-looking tokens', () => {
  assert.equal(sanitizeUntrustedText('<b>Hello</b> sk-secretvalue123'), 'Hello [redacted]');
  assert.equal(boundConversation([{ role: 'user', text: 'a'.repeat(100) }, { role: 'user', text: 'keep' }], 2).at(-1)?.text, 'keep');
});

test('billing exhaustion maps to a safe customer-facing error', () => {
  assert.equal(assistantFailure({ status: 402 }).code, 'AI_BILLING_EXHAUSTED');
});

test('Secret Manager resource names must be explicit project secrets', () => {
  assert.equal(normalizeSecretResource('projects/demo/secrets/openai-key'), 'projects/demo/secrets/openai-key/versions/latest');
  assert.throws(() => normalizeSecretResource('openai-key'), /Invalid Secret Manager/);
});

async function withCustomerApi(generate: ((request: unknown) => Promise<{ text: string }>) | null, run: (base: string) => Promise<void>, reserve: () => Promise<void> = async () => { throw new Error('FAQ must not reserve paid usage'); }) {
  const app = express();
  app.use(express.json());
  app.post('/api/ai/customer-assistant', createAssistantHandler('customer', {
    model: 'gpt-6-luna',
    generate: generate as never,
    knowledge: { customer: async () => knowledge },
    access: {
      timeoutMs: 1000,
      authorize: async () => ({ uid: 'cust-1', role: 'customer', salonId: 'salon-a' }),
      reserve,
      businessData: async () => ({}),
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test('customer FAQ answers without calling the provider or reserving paid usage', async () => {
  let calls = 0;
  await withCustomerApi(async () => { calls++; return { text: 'should not run' }; }, async (base) => {
    const response = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'What services and prices do you have?' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.text, /\$75/);
    assert.equal(calls, 0);
  });
});

test('resolveConfiguredSecret prefers the environment key and skips Secret Manager', async () => {
  const { resolveConfiguredSecret } = await import('../src/server/ai/secrets');
  assert.equal(await resolveConfiguredSecret({ envValue: 'env-fixture-key', secretResource: 'projects/demo/secrets/openai-key' }), 'env-fixture-key');
  assert.equal(await resolveConfiguredSecret({}), undefined);
});

test('customer FAQ remains available when the provider fails and non-FAQ errors stay mapped', async () => {
  await withCustomerApi(async () => { throw Object.assign(new Error('SECRET-provider-message'), { status: 402 }); }, async (base) => {
    const faq = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'How do I book an appointment?' }),
    });
    assert.equal(faq.status, 200);
    const response = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'Give me a custom silk press routine for humidity' }),
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, 'AI_BILLING_EXHAUSTED');
    assert.equal(JSON.stringify(body).includes('SECRET'), false);
  }, async () => {});
});

test('customer FAQ remains available when the provider is missing', async () => {
  await withCustomerApi(null, async (base) => {
    const faq = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'How do I book an appointment?' }),
    });
    assert.equal(faq.status, 200);
    const fallback = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'Give me a custom silk press routine for humidity' }),
    });
    assert.equal(fallback.status, 503);
    assert.equal((await fallback.json()).error.code, 'AI_NOT_CONFIGURED');
  });
});

test('mixed pricing and hair-care questions call the provider with verified catalog prices', async () => {
  let captured: { instructions?: string } | undefined;
  await withCustomerApi(async (request) => {
    captured = request as { instructions?: string };
    return { text: 'A silk press is listed at the verified catalog price. Keep the finish wrapped overnight and avoid heavy oils.', usage: { inputTokens: 40, outputTokens: 24 } };
  }, async (base) => {
    const response = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'How much does it cost to care for 4C hair after a silk press?' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.text, /verified catalog price/);
    assert.equal(String(body.text).includes('verified services and prices'), false);
    assert.match(String(captured?.instructions || ''), /"price":75/);
    assert.match(String(captured?.instructions || ''), /Never invent appointment availability, prices/);
  }, async () => {});
});

test('mixed-intent questions do not fall back to a catalog FAQ when the provider is missing', async () => {
  await withCustomerApi(null, async (base) => {
    const response = await fetch(`${base}/api/ai/customer-assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'How much does it cost to prepare for my appointment?' }),
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, 'AI_NOT_CONFIGURED');
    assert.equal(JSON.stringify(body).includes('verified services and prices'), false);
  });
});

test('customer and owner chat layouts keep mobile and desktop constraints', () => {
  const customer = readFileSync(new URL('../src/components/customer/CustomerAIAssistant.tsx', import.meta.url), 'utf8');
  const owner = readFileSync(new URL('../src/components/owner/OwnerAIAssistant.tsx', import.meta.url), 'utf8');
  for (const source of [customer, owner]) {
    assert.match(source, /max-w-/);
    assert.match(source, /min-h-\[460px\]/);
    assert.match(source, /overflow-x-auto/);
    assert.match(source, /aria-label="Send message"/);
  }
});
