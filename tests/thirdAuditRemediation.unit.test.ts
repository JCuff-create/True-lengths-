/**
 * Third-audit remediation unit checks. These assert the secure outcome.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnrollmentHandlers } from '../src/server/enrollment';
import { createGiftCardHandlers } from '../src/server/giftCards';
import { giftCardEmulatorPayEnabled } from '../src/server/runtimeConfig';

function mockRes() {
  const result: { statusCode: number; body: any } = { statusCode: 200, body: undefined };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
    setHeader() {
      return res;
    },
  };
  return { res, result };
}

function memoryDb(seed: Record<string, Record<string, unknown>> = {}) {
  const store = new Map<string, Record<string, unknown>>(Object.entries(seed));
  const db = {
    doc(path: string) {
      return {
        path,
        async get() {
          const data = store.get(path);
          return { exists: Boolean(data), data: () => data };
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<unknown>) {
      const tx = {
        async get(ref: { path: string }) {
          const data = store.get(ref.path);
          return { exists: Boolean(data), data: () => data };
        },
        set(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, data);
        },
        update(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...data });
        },
        create(ref: { path: string }, data: Record<string, unknown>) {
          if (store.has(ref.path)) throw Object.assign(new Error('already exists'), { status: 409 });
          store.set(ref.path, data);
        },
      };
      return fn(tx);
    },
  };
  return { store, db };
}

test('TA-04 booking links with missing, invalid, or expired expiration dates fail closed', async () => {
  for (const [linkId, expiresAt] of [
    ['BK-LEGACY01', undefined],
    ['BK-INVALID1', 'not-a-date'],
    ['BK-EXPIRED1', '2020-01-01T00:00:00.000Z'],
  ] as const) {
    const { store, db } = memoryDb({
      [`salonEnrollmentLinks/${linkId}`]: {
        linkId, salonId: 'salon-a', type: 'booking', status: 'active', ...(expiresAt ? { expiresAt } : {}),
      },
    });
    const handlers = createEnrollmentHandlers({
      db: db as any,
      verifyToken: async () => ({ uid: 'walker', email: 'walker@example.com', email_verified: true }),
    });
    const read = mockRes();
    await handlers.readBookingLink({ params: { linkId } } as any, read.res as any, (() => undefined) as any);
    const enroll = mockRes();
    await handlers.registerCustomer(
      { header: () => 'Bearer token', body: { enrollmentCode: linkId, name: 'Walker' } } as any,
      enroll.res as any,
      (() => undefined) as any
    );
    assert.equal(read.result.statusCode, 404, `${linkId} read`);
    assert.equal(enroll.result.statusCode === 403 || enroll.result.statusCode === 404, true, `${linkId} enroll`);
    assert.equal(store.has('users/walker'), false);
  }
});

test('TA-02 public salon registration enrolls a verified customer without a privileged credential', async () => {
  const { store, db } = memoryDb({
    'salons/salon-a': { id: 'salon-a', name: 'Salon A' },
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'public-1', email: 'public1@example.com', email_verified: true }),
  });
  const read = mockRes();
  await handlers.readPublicSalon({ params: { salonId: 'salon-a' } } as any, read.res as any, (() => undefined) as any);
  assert.equal(read.result.statusCode, 200);
  assert.equal(read.result.body.salonId, 'salon-a');
  assert.equal(read.result.body.salonName, 'Salon A');
  const enroll = mockRes();
  await handlers.registerCustomer(
    { header: () => 'Bearer token', body: { publicSalonId: 'salon-a', name: 'Public One' } } as any,
    enroll.res as any,
    (() => undefined) as any
  );
  assert.equal(enroll.result.statusCode, 200);
  assert.equal(store.get('users/public-1')?.role, 'customer');
  assert.equal(store.get('users/public-1')?.salonId, 'salon-a');
  assert.equal(store.get('users/public-1')?.status, 'active');
});

test('TA-02 public registration rejects unknown salons, unverified email, and privilege escalation', async () => {
  const { store, db } = memoryDb({
    'salons/salon-a': { id: 'salon-a', name: 'Salon A' },
  });
  const unverified = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'public-u', email: 'publicu@example.com', email_verified: false }),
  });
  const unknown = mockRes();
  await unverified.registerCustomer(
    { header: () => 'Bearer token', body: { publicSalonId: 'salon-missing', name: 'Nobody' } } as any,
    unknown.res as any,
    (() => undefined) as any
  );
  assert.equal(unknown.result.statusCode, 403);

  const verified = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'public-2', email: 'public2@example.com', email_verified: true }),
  });
  const missing = mockRes();
  await verified.registerCustomer(
    { header: () => 'Bearer token', body: { publicSalonId: 'salon-missing', name: 'Nobody' } } as any,
    missing.res as any,
    (() => undefined) as any
  );
  assert.equal(missing.result.statusCode, 404);

  const forged = mockRes();
  await verified.registerCustomer(
    { header: () => 'Bearer token', body: { publicSalonId: 'salon-a', name: 'Public Two', role: 'owner' } } as any,
    forged.res as any,
    (() => undefined) as any
  );
  assert.equal(forged.result.statusCode, 400);
  assert.equal(store.has('users/public-2'), false);
});

test('TA-03 gift-card redemption requires an idempotency key', async () => {
  const writes: string[] = [];
  const handlers = createGiftCardHandlers({
    db: {
      doc(path: string) {
        return {
          path,
          async get() {
            return {
              exists: true,
              data: () => path.startsWith('users/')
                ? { role: 'stylist', status: 'active', salonId: 'salon-a' }
                : { salonId: 'salon-a', currentBalance: 100, initialBalance: 100 },
            };
          },
        };
      },
      async runTransaction(fn: any) {
        writes.push('tx');
        return fn({
          get: async () => ({ exists: true, data: () => ({ salonId: 'salon-a', currentBalance: 100 }) }),
          update() { writes.push('update'); },
          create() { writes.push('create'); },
        });
      },
    } as any,
    verifyToken: async () => ({ uid: 'stylist-a' }),
  });
  const missing = mockRes();
  await handlers.redeem(
    { header: (name: string) => name.toLowerCase() === 'authorization' ? 'Bearer token' : undefined, body: { cardId: 'gc-a', amount: 10 } } as any,
    missing.res as any,
    (() => undefined) as any
  );
  assert.equal(missing.result.statusCode, 400);
  assert.equal(writes.length, 0);
});

test('TA-03 gift-card client preserves one idempotency key across retries', async () => {
  const { redeemGiftCard } = await import('../src/lib/giftCardClient');
  const keys: string[] = [];
  const fetcher = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}'));
    keys.push(body.idempotencyKey);
    if (keys.length === 1) throw new Error('network');
    return new Response(JSON.stringify({
      ok: true, redemptionId: 'r1', cardId: 'gc-a', previousBalance: 100, currentBalance: 90, replayed: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const storage = new MapStorage();
  await assert.rejects(() => redeemGiftCard({
    cardId: 'gc-a', amount: 10, token: 'token', fetcher: fetcher as any, storage,
  }));
  const receipt = await redeemGiftCard({
    cardId: 'gc-a', amount: 10, token: 'token', fetcher: fetcher as any, storage,
  });
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(receipt.currentBalance, 90);
});

class MapStorage {
  private data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}
test('production gift-card purchasing stays disabled', () => {
  assert.equal(giftCardEmulatorPayEnabled({
    NODE_ENV: 'production',
    ALLOW_EMULATOR_GIFT_CARD_PAY: '1',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), false);
});
