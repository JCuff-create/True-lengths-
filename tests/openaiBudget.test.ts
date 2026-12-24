import assert from 'node:assert/strict';
import test from 'node:test';
import { createAiBudget } from '../src/server/ai/budget';
import { createSalonResponseCache } from '../src/server/ai/cache';
import { AiAccessError } from '../src/server/aiAccess';

function memoryDb() {
  const docs = new Map<string, Record<string, unknown>>();
  const api = {
    doc(path: string) {
      return {
        path,
        async get() {
          const data = docs.get(path);
          return { exists: Boolean(data), data: () => data };
        },
        async set(value: Record<string, unknown>, options?: { merge?: boolean }) {
          docs.set(path, options?.merge ? { ...(docs.get(path) || {}), ...value } : value);
        },
      };
    },
    async runTransaction(work: (transaction: {
      getAll: (...refs: Array<{ path: string }>) => Promise<Array<{ data: () => Record<string, unknown> | undefined }>>;
      set: (ref: { path: string }, value: Record<string, unknown>, options?: { merge?: boolean }) => void;
    }) => Promise<void>) {
      const transaction = {
        async getAll(...refs: Array<{ path: string }>) {
          return refs.map((ref) => ({ data: () => docs.get(ref.path) }));
        },
        set(ref: { path: string }, value: Record<string, unknown>, options?: { merge?: boolean }) {
          docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) || {}), ...value } : value);
        },
      };
      await work(transaction);
    },
  };
  return { api, docs };
}

test('monthly salon and application budgets reject concurrent overspend', async () => {
  const { api } = memoryDb();
  const budget = createAiBudget({
    db: api as never,
    config: { userMonthlySpendCents: 100, salonMonthlySpendCents: 1, appMonthlySpendCents: 1, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
    now: () => Date.parse('2026-12-21T00:00:00Z'),
  });
  const actor = { uid: 'u1', salonId: 'salon-a', role: 'customer' as const };
  const signal = new AbortController().signal;
  await budget.reserve(actor, 8000, signal);
  await assert.rejects(budget.reserve(actor, 8000, signal), (error: unknown) => error instanceof AiAccessError && error.code === 'AI_BUDGET_EXHAUSTED');
});

test('usage recording stores tokens and estimated cost after a reservation', async () => {
  const { api, docs } = memoryDb();
  const budget = createAiBudget({
    db: api as never,
    config: { userMonthlySpendCents: 100, salonMonthlySpendCents: 500, appMonthlySpendCents: 10000, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
    now: () => Date.parse('2026-12-21T00:00:00Z'),
  });
  const actor = { uid: 'u1', salonId: 'salon-a', role: 'owner' as const };
  const reservation = await budget.reserve(actor, 2000, new AbortController().signal);
  await budget.record(actor, reservation, { inputTokens: 1000, outputTokens: 200 });
  const stored = [...docs.values()].find((value) => value.inputTokens === 1000);
  assert(stored);
  assert.equal(stored?.outputTokens, 200);
  assert.equal(stored?.estimatedCostMicros, 200);
});

test('unverified usage leaves the reservation in place instead of recording zero cost', async () => {
  const { api, docs } = memoryDb();
  const budget = createAiBudget({
    db: api as never,
    config: { userMonthlySpendCents: 100, salonMonthlySpendCents: 500, appMonthlySpendCents: 10000, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
    now: () => Date.parse('2026-12-21T00:00:00Z'),
  });
  const actor = { uid: 'u1', salonId: 'salon-a', role: 'owner' as const };
  const reservation = await budget.reserve(actor, 1424, new AbortController().signal);
  await budget.record(actor, reservation, { inputTokens: 0, outputTokens: 0 });
  const stored = [...docs.values()].find((value) => value.requests === 1);
  assert.equal(stored?.estimatedCostMicros, 1424);
  assert.equal(stored?.reservedCostMicros, 1424);
});

test('response cache is isolated by salon and ignores expired entries', async () => {
  const { api } = memoryDb();
  let now = Date.parse('2026-12-21T00:00:00Z');
  const cache = createSalonResponseCache(api as never, 60, () => now);
  await cache.set('salon-a', 'What are your hours?', { text: 'Salon A hours', suggestions: ['Book'] });
  await cache.set('salon-b', 'What are your hours?', { text: 'Salon B hours', suggestions: ['Book'] });
  assert.equal((await cache.get('salon-a', 'What are your hours?'))?.text, 'Salon A hours');
  assert.equal((await cache.get('salon-b', 'What are your hours?'))?.text, 'Salon B hours');
  now += 61_000;
  assert.equal(await cache.get('salon-a', 'What are your hours?'), null);
});
