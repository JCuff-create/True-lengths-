import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createAssistantHandler } from '../src/server/assistant';
import { createSalonResponseCache } from '../src/server/ai/cache';
import type { CustomerKnowledge } from '../src/server/ai/knowledge';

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
        async set(value: Record<string, unknown>) {
          docs.set(path, value);
        },
      };
    },
  };
}

const customerA: CustomerKnowledge = {
  salonName: 'Fixture Salon',
  hoursNote: 'Hours are listed per stylist.',
  services: [{ name: 'Silk Press', category: 'Silk Press', price: 75, durationMinutes: 90, description: 'Smooth finish' }],
  stylists: [{ name: 'Amina', roleTitle: 'Master Stylist', specialties: ['Silk Press'], hours: ['Monday: 9:00 AM–5:00 PM'] }],
  appointments: [{ date: '2026-12-22', time: '10:00 AM', serviceName: 'Silk Press', stylistName: 'Amina', status: 'upcoming' }],
};
const customerB: CustomerKnowledge = {
  ...customerA,
  appointments: [{ date: '2026-12-28', time: '3:00 PM', serviceName: 'Retwist', stylistName: 'Amina', status: 'upcoming' }],
};

test('personalized AI replies are not reused across synthetic customers in the same salon', async () => {
  const db = memoryDb();
  const cache = createSalonResponseCache(db as never, 900);
  let actor = { uid: 'cust-a', role: 'customer' as const, salonId: 'salon-a' };
  let knowledge = customerA;
  const seenAppointments: string[] = [];
  const app = express();
  app.use(express.json());
  app.post('/api/ai/customer-assistant', createAssistantHandler('customer', {
    model: 'gpt-6-luna',
    generate: async (request) => {
      const context = JSON.parse(String(request.instructions).split('Verified salon context:\n')[1].split('\n')[0]);
      const date = context.appointments?.[0]?.date || 'no-appointment';
      seenAppointments.push(date);
      return {
        text: `Care plan for the signed-in customer visit on ${date}.`,
        usage: { inputTokens: 40, outputTokens: 20 },
      };
    },
    knowledge: { customer: async () => knowledge },
    cache,
    access: {
      timeoutMs: 1000,
      authorize: async () => actor,
      reserve: async () => {},
      businessData: async () => ({}),
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  try {
    const first = await fetch(`http://127.0.0.1:${address.port}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'How can I prepare for my appointment?' }),
    });
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.match(firstBody.text, /2026-12-22/);
    actor = { uid: 'cust-b', role: 'customer', salonId: 'salon-a' };
    knowledge = customerB;
    const second = await fetch(`http://127.0.0.1:${address.port}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'How can I prepare for my appointment?' }),
    });
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.match(secondBody.text, /2026-12-28/);
    assert.equal(String(secondBody.text).includes('2026-12-22'), false);
    assert.deepEqual(seenAppointments, ['2026-12-22', '2026-12-28']);
    assert.equal([...db.docs.values()].some((entry) => String(entry.text || '').includes('2026-12-22')), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('public FAQ cache never stores another customer appointment list', async () => {
  const db = memoryDb();
  const cache = createSalonResponseCache(db as never, 900);
  const app = express();
  app.use(express.json());
  app.post('/api/ai/customer-assistant', createAssistantHandler('customer', {
    model: 'gpt-6-luna',
    generate: async () => { throw new Error('FAQ must not call the provider'); },
    knowledge: { customer: async () => customerA },
    cache,
    access: {
      timeoutMs: 1000,
      authorize: async () => ({ uid: 'cust-a', role: 'customer', salonId: 'salon-a' }),
      reserve: async () => { throw new Error('FAQ must not reserve paid usage'); },
      businessData: async () => ({}),
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/ai/customer-assistant`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'When is my appointment?' }),
    });
    assert.equal(response.status, 200);
    assert.match((await response.json()).text, /2026-12-22/);
    assert.equal(db.docs.size, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
