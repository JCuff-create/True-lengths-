import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createAiBudget } from '../src/server/ai/budget.ts';
import { AiAccessError } from '../src/server/aiAccess.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const projectId = 'demo-truelengths-ai-budget';
const first = initializeApp({ projectId }, `budget-a-${randomUUID()}`);
const second = initializeApp({ projectId }, `budget-b-${randomUUID()}`);
const dbA = getFirestore(first);
const dbB = getFirestore(second);
const config = { userMonthlySpendCents: 100, salonMonthlySpendCents: 1, appMonthlySpendCents: 1, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 };
const actor = { uid: 'budget-user', salonId: 'budget-salon', role: 'customer' };
const signal = new AbortController().signal;

try {
  const budgetA = createAiBudget({ db: dbA, config, now: () => Date.parse('2026-12-21T12:00:00Z') });
  const budgetB = createAiBudget({ db: dbB, config, now: () => Date.parse('2026-12-21T12:00:00Z') });
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, index) => (index % 2 ? budgetA : budgetB).reserve(actor, 6000, signal)));
  const admitted = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(admitted.length, 1, 'Only one concurrent reservation may fit in a 1-cent budget');
  assert.equal(rejected.length, 5);
  for (const result of rejected) {
    assert(result.reason instanceof AiAccessError && result.reason.code === 'AI_BUDGET_EXHAUSTED');
  }
  const reservation = admitted[0].value;
  await budgetA.record(actor, reservation, { inputTokens: 1000, outputTokens: 200 });
  const month = '2026-12';
  const spend = await dbB.collection('aiUsage').get();
  const recorded = spend.docs.map((doc) => doc.data()).find((data) => data.inputTokens === 1000);
  assert(recorded, 'Token usage must be recorded after a successful reservation');
  assert.equal(recorded.outputTokens, 200);
  assert.equal(recorded.month, month);
  console.log('PASS concurrent monthly AI budgets cannot overspend across instances');
} finally {
  await deleteApp(second);
  await deleteApp(first);
}
