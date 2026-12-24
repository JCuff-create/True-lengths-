#!/usr/bin/env node
/**
 * Limited live OpenAI check using synthetic salon data only.
 *
 * Dry run (no paid request):
 *   node scripts/openai-live-check.mjs --dry-run
 *
 * Paid run, only after explicit authorization:
 *   ALLOW_LIVE_OPENAI_TEST=1 OPENAI_API_KEY=... node scripts/openai-live-check.mjs
 *
 * This script never prints the API key. It refuses to call OpenAI unless
 * ALLOW_LIVE_OPENAI_TEST=1 is set.
 */
import { createOpenAiGenerate } from '../src/server/ai/openaiProvider.ts';
import {
  aiRuntimeConfiguration,
  estimateCostMicros,
  estimateReservationMicros,
  selectedModel,
} from '../src/server/ai/config.ts';
import { customerInstruction } from '../src/server/ai/prompts.ts';
import { verifiedTokenUsage } from '../src/server/ai/usage.ts';
import { classifyCustomerFaqIntent } from '../src/server/ai/faq.ts';
import { createAiBudget } from '../src/server/ai/budget.ts';

const dryRun = process.argv.includes('--dry-run');
const authorized = process.env.ALLOW_LIVE_OPENAI_TEST === '1';
const config = aiRuntimeConfiguration(process.env);
const model = selectedModel(config);

const syntheticContext = {
  salonName: 'Synthetic Verify Salon',
  hoursNote: 'Published hours come from stylist availability.',
  services: [{ name: 'Silk Press', category: 'Silk Press', price: 75, durationMinutes: 90 }],
  stylists: [{ name: 'Amina Synthetic', roleTitle: 'Master Stylist', specialties: ['Silk Press'] }],
  appointments: [],
};

function redact(value) {
  return String(value || '').replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]');
}

function memoryBudgetDb() {
  const docs = new Map();
  return {
    docs,
    api: {
      doc(path) {
        return { path };
      },
      async runTransaction(work) {
        const transaction = {
          async getAll(...refs) {
            return refs.map((ref) => ({ data: () => docs.get(ref.path) }));
          },
          set(ref, value, options) {
            docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) || {}), ...value } : value);
          },
        };
        await work(transaction);
      },
    },
  };
}

console.log(JSON.stringify({
  mode: dryRun ? 'dry-run' : authorized ? 'live-authorized' : 'blocked',
  provider: config.provider,
  model,
  reasoningEffort: config.reasoningEffort,
  maxOutputTokens: Math.min(config.maxOutputTokens, 128),
  userMonthlySpendCents: config.userMonthlySpendCents,
  salonMonthlySpendCents: config.salonMonthlySpendCents,
  appMonthlySpendCents: config.appMonthlySpendCents,
  reservationMicros: estimateReservationMicros(config),
  keyConfigured: Boolean(config.openaiApiKey),
  mixedIntentRoutesToProvider: classifyCustomerFaqIntent('How much does it cost to care for 4C hair after a silk press?') === null,
  catalogFaqRemainsDeterministic: classifyCustomerFaqIntent('How much is a silk press?') === 'catalog',
}, null, 2));

if (config.provider !== 'openai' || model !== (process.env.OPENAI_MODEL?.trim() || 'gpt-6-luna')) {
  console.error('Live check expects the OpenAI provider and the configured GPT-6 Luna model.');
  process.exit(1);
}

if (dryRun) {
  console.log('Dry run complete. No OpenAI request was made.');
  process.exit(0);
}

if (!authorized) {
  console.error('Paid OpenAI requests are blocked. Re-run with ALLOW_LIVE_OPENAI_TEST=1 only after explicit authorization.');
  process.exit(2);
}

if (!config.openaiApiKey) {
  console.error('OPENAI_API_KEY is missing. No paid request was made.');
  process.exit(2);
}

const generate = createOpenAiGenerate(config.openaiApiKey, 25000);
const budgetDb = memoryBudgetDb();
const budget = createAiBudget({ db: budgetDb.api, config });
const actor = { uid: 'synthetic-live-user', salonId: 'synthetic-live-salon', role: 'customer' };
const reservation = await budget.reserve(actor, estimateReservationMicros(config), new AbortController().signal);

const result = await generate({
  model,
  instructions: customerInstruction(syntheticContext),
  input: [{ role: 'user', text: 'How much is a silk press at this salon, and how should I protect the finish overnight?' }],
  maxOutputTokens: Math.min(config.maxOutputTokens, 128),
  reasoningEffort: config.reasoningEffort,
  signal: AbortSignal.timeout(25000),
});

const usage = verifiedTokenUsage(result.usage);
await budget.record(actor, reservation, usage || { inputTokens: 0, outputTokens: 0 });
const spend = [...budgetDb.docs.values()][0] || {};

console.log(JSON.stringify({
  textPreview: redact(result.text).slice(0, 400),
  usage: usage || null,
  usageVerified: Boolean(usage),
  estimatedCostMicros: usage ? estimateCostMicros(usage, config) : null,
  recordedEstimatedCostMicros: spend.estimatedCostMicros ?? null,
  unreconciledRequests: spend.unreconciledRequests ?? 0,
  reservationKeptWithoutUsage: !usage && spend.estimatedCostMicros === reservation.reservedMicros,
}, null, 2));

if (!result.text?.trim()) {
  console.error('Live check failed: empty model response.');
  process.exit(1);
}
if (usage && spend.estimatedCostMicros !== estimateCostMicros(usage, config)) {
  console.error('Live check failed: recorded cost did not match verified usage.');
  process.exit(1);
}
console.log('Live check complete.');
