import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createAssistantHandler } from '../src/server/assistant';
import { createMarketingCopyHandler } from '../src/server/marketing';
import { createOpenAiGenerate } from '../src/server/ai/openaiProvider';
import { createAiBudget, globalBudgetAlertPercent } from '../src/server/ai/budget';
import { aiRuntimeConfiguration } from '../src/server/ai/config';
import { verifiedTokenUsage } from '../src/server/ai/usage';

function memoryDb() {
  const docs = new Map<string, Record<string, unknown>>();
  return {
    docs,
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
      await work({
        async getAll(...refs) {
          return refs.map((ref) => ({ data: () => docs.get(ref.path) }));
        },
        set(ref, value, options) {
          docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) || {}), ...value } : value);
        },
      });
    },
  };
}

async function withServer(setup: (app: express.Express) => void, run: (base: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  setup(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
}

test('missing provider usage is not treated as confirmed zero-cost consumption', () => {
  assert.equal(verifiedTokenUsage(undefined), null);
  assert.equal(verifiedTokenUsage({ inputTokens: 0, outputTokens: 0 }), null);
  assert.deepEqual(verifiedTokenUsage({ inputTokens: 12, outputTokens: 4 }), { inputTokens: 12, outputTokens: 4 });
});

test('omitted OpenAI usage keeps the monthly reservation in place', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.openai.com')) {
      return new Response(JSON.stringify({
        id: 'resp_fixture',
        output_text: 'Owner summary without provider usage',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Owner summary without provider usage' }] }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  const db = memoryDb();
  const config = aiRuntimeConfiguration({});
  const budget = createAiBudget({ db: db as never, config, now: () => Date.parse('2026-12-21T00:00:00Z') });
  try {
    await withServer((app) => {
      app.post('/api/ai/owner-assistant', createAssistantHandler('owner', {
        model: 'gpt-6-luna',
        generate: createOpenAiGenerate('openai-fixture-key'),
        budget,
        runtime: config,
        access: {
          timeoutMs: 2000,
          authorize: async () => ({ uid: 'owner-1', role: 'owner', salonId: 'salon-a' }),
          reserve: async () => {},
          businessData: async () => ({ totalRevenue: 125 }),
        },
      }));
    }, async (base) => {
      const response = await originalFetch(`${base}/api/ai/owner-assistant`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Summarize revenue' }),
      });
      assert.equal(response.status, 200);
      const spend = [...db.docs.values()].find((value) => value.month === '2026-12' && Number(value.requests) === 1 && 'estimatedCostMicros' in value);
      assert(spend);
      assert.equal(spend?.estimatedCostMicros, 1424);
      assert.equal(spend?.reservedCostMicros, 1424);
      assert.equal(spend?.inputTokens, 0);
      assert.equal((spend?.unreconciledRequests || 0) >= 1, true);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('marketing copy honors the configured output-token limit', async () => {
  let seen = 0;
  await withServer((app) => {
    app.post('/api/marketing/copy', createMarketingCopyHandler({
      model: 'gpt-6-luna',
      generate: async (request) => {
        seen = request.maxOutputTokens;
        return { text: 'Book this week.', usage: { inputTokens: 10, outputTokens: 8 } };
      },
      maxOutputTokens: 256,
      runtime: { ...aiRuntimeConfiguration({ AI_MAX_OUTPUT_TOKENS: '256' }), maxOutputTokens: 256 },
      access: {
        timeoutMs: 1000,
        authorize: async () => ({ uid: 'owner-1', role: 'owner', salonId: 'salon-a' }),
        reserve: async () => {},
        businessData: async () => ({}),
      },
    }));
  }, async (base) => {
    const response = await fetch(`${base}/api/marketing/copy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ segment: 'All Customers', channel: 'sms', title: 'Holiday hours' }),
    });
    assert.equal(response.status, 200);
    assert.equal(seen, 256);
  });
});

test('per-user monthly budget rejects spend even when salon and global caps remain', async () => {
  const db = memoryDb();
  const budget = createAiBudget({
    db: db as never,
    config: { userMonthlySpendCents: 1, salonMonthlySpendCents: 500, appMonthlySpendCents: 10000, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
    now: () => Date.parse('2026-12-21T00:00:00Z'),
  });
  const actor = { uid: 'u1', salonId: 'salon-a', role: 'customer' as const };
  const signal = new AbortController().signal;
  await budget.reserve(actor, 8000, signal);
  await assert.rejects(budget.reserve(actor, 8000, signal), /monthly AI spending limit/);
});

test('global budget alerts fire at 50, 75, and 90 percent without raising caps', async () => {
  const alerts: number[] = [];
  const db = memoryDb();
  const budget = createAiBudget({
    db: db as never,
    config: { userMonthlySpendCents: 10000, salonMonthlySpendCents: 10000, appMonthlySpendCents: 1, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
    now: () => Date.parse('2026-12-21T00:00:00Z'),
    alert: (level) => { alerts.push(level); },
  });
  const actor = { uid: 'u1', salonId: 'salon-a', role: 'owner' as const };
  const signal = new AbortController().signal;
  await budget.reserve(actor, 5000, signal);
  await budget.reserve(actor, 2500, signal);
  await budget.reserve(actor, 1500, signal);
  assert.deepEqual(alerts, [50, 75, 90]);
  assert.equal(globalBudgetAlertPercent(9000, 10000), 90);
  await assert.rejects(budget.reserve(actor, 2000, signal), /monthly AI spending limit/);
});
